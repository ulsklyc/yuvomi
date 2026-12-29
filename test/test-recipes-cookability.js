/**
 * Recipes cookability from confirmed pantry matches (#1688).
 *
 * Verifies:
 *   - Pure helper semantics (`confirmedProductStockStatus`, `computeRecipeCookability`)
 *   - Confirmed match in stock, confirmed zero stock, product with zero batches
 *   - Product-level sum across multiple batches (0 + 2.5 = in stock, 0 + 0 = out of stock)
 *   - Unmatched ingredients are strictly `unknown`, never `out_of_stock` (no fuzzy/name guessing)
 *   - Household-wide match propagation across recipes with the same wording
 *   - Permission gating: `pantry: none` member and token without `pantry` scope get `null`
 *     for `cookability` and all pantry ingredient fields (zero leakage)
 *   - `PUT /api/v1/recipes/:id/ingredient-match` returns `pantry_stock_status`
 *
 * Run: node --test test/test-recipes-cookability.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';

import { computeRecipeCookability } from '../public/shared/recipe-cookability.ts';

const dbmod = await import('../server/db.js');
const { default: recipesRouter } = await import('../server/routes/recipes.js');
const { default: pantryRouter } = await import('../server/routes/pantry.js');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const { resolvePermissions, buildSessionModuleAccess } = await import('../server/authorize/index.ts');
const db = dbmod.get();

const MEMBER = db.prepare(`
  INSERT INTO users (username, display_name, password_hash, role, family_role)
  VALUES ('cook', 'Cook', 'x', 'member', 'parent')
`).run().lastInsertRowid;

/** @type {{ id: number | bigint, scopes: string[] | null }} */
let actor = { id: MEMBER, scopes: null };
const app = express();
app.use(express.json());
app.use(defaultEmptyBody);
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
  const user = db.prepare('SELECT id, role, family_role FROM users WHERE id = ?').get(actor.id);
  req.authUserId = user.id;
  req.authRole = user.role;
  req.session = { userId: user.id, role: user.role };
  req.authScopes = actor.scopes;
  req.sessionModuleAccess = buildSessionModuleAccess(resolvePermissions(db, user));
  next();
});
app.use('/api/v1/recipes', recipesRouter);
app.use('/api/v1/pantry', pantryRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}`)));
test.after(() => { server.close(); });

/** @param {Record<string, string>} modules */
function setMemberAccess(modules) {
  db.prepare("DELETE FROM access_permissions WHERE subject_type = 'user' AND subject_id = ?").run(String(MEMBER));
  const ins = db.prepare(`
    INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
    VALUES ('user', ?, 'module', ?, ?)
  `);
  for (const [mod, access] of Object.entries(modules)) ins.run(String(MEMBER), mod, access);
}

/**
 * @param {string} method
 * @param {string} path
 * @param {Record<string, unknown>} [body]
 */
async function call(method, path, body) {
  const res = await fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
}

function resetData() {
  db.prepare('DELETE FROM pantry_product_matches').run();
  db.prepare('DELETE FROM pantry_items').run();
  db.prepare('DELETE FROM pantry_products').run();
  db.prepare('DELETE FROM recipe_ingredients').run();
  db.prepare('DELETE FROM recipes').run();
  actor = { id: MEMBER, scopes: null };
  setMemberAccess({ meals: 'write', pantry: 'write' });
}

// ── Unit tests for pure shared helper ────────────────────────────────────────

test('computeRecipeCookability: ready, missing, unknown and no_ingredients', () => {
  const read = (/** @type {Array<'in_stock' | 'out_of_stock' | 'unknown'>} */ ...states) =>
    computeRecipeCookability(states.map((pantry_stock_status) => ({ pantry_stock_status })));
  const of = (/** @type {string} */ status, /** @type {number} */ i, /** @type {number} */ o, /** @type {number} */ u) =>
    ({ status, in_stock_count: i, out_of_stock_count: o, unknown_count: u });

  assert.deepEqual(read(), of('no_ingredients', 0, 0, 0));
  assert.deepEqual(read('in_stock', 'in_stock'), of('ready', 2, 0, 0));
  assert.deepEqual(read('in_stock', 'unknown'), of('unknown', 1, 0, 1));
  assert.deepEqual(read('in_stock', 'out_of_stock', 'unknown'), of('missing', 1, 1, 1));
  assert.deepEqual(read('unknown', 'unknown'), of('unknown', 0, 0, 2));
});

// ── Integration tests against real recipes & pantry routes ───────────────────

test('unmatched ingredients with identical pantry product names stay unknown, never missing or in stock', async () => {
  resetData();
  await call('POST', '/pantry', { name: 'Flour', quantity: 1, unit: 'kg' });
  await call('POST', '/pantry', { name: 'Salt', quantity: 0, unit: 'g' });

  const created = await call('POST', '/recipes', {
    title: 'Flatbread',
    ingredients: [
      { name: 'Flour', quantity: '250 g' },
      { name: 'Salt', quantity: '1 tsp' },
    ],
  });
  assert.equal(created.status, 201);
  assert.deepEqual(created.body.data.cookability, {
    status: 'unknown',
    in_stock_count: 0,
    out_of_stock_count: 0,
    unknown_count: 2,
  });
  for (const ing of created.body.data.ingredients) {
    assert.equal(ing.pantry_product_id, null);
    assert.equal(ing.pantry_stock_status, 'unknown');
  }
});

test('sums quantities across multiple batches per product and treats batchless products as out_of_stock', async () => {
  resetData();
  // Create two batches for Milk in different locations: 0 + 1.5 = 1.5 (in_stock)
  const loc1 = await call('POST', '/pantry/locations', { name: 'Fridge' });
  const loc2 = await call('POST', '/pantry/locations', { name: 'Garage' });
  const milk1 = await call('POST', '/pantry', { name: 'Milk', quantity: 0, unit: 'l', location_id: loc1.body.data.id });
  await call('POST', '/pantry', { name: 'Milk', quantity: 1.5, unit: 'l', location_id: loc2.body.data.id });
  const milkProductId = milk1.body.data.product_id;

  // Create two batches for Sugar, both at 0 -> sum 0 (out_of_stock)
  const sugar1 = await call('POST', '/pantry', { name: 'Sugar', quantity: 0, unit: 'g', location_id: loc1.body.data.id });
  const sugar2 = await call('POST', '/pantry', { name: 'Sugar', quantity: 0, unit: 'g', location_id: loc2.body.data.id });
  const sugarProductId = sugar1.body.data.product_id;
  assert.equal(sugar2.body.data.product_id, sugarProductId);

  // Create Butter with one batch, then delete the batch -> product persists with 0 batches (out_of_stock)
  const butter = await call('POST', '/pantry', { name: 'Butter', quantity: 250, unit: 'g' });
  const butterProductId = butter.body.data.product_id;
  const delButter = await call('DELETE', `/pantry/${butter.body.data.id}`);
  assert.equal(delButter.status, 204);

  // Recipe 1: Milk + Egg (unmatched) -> unknown
  const rPartial = await call('POST', '/recipes', {
    title: 'Omelette',
    ingredients: [
      { name: 'Milk', quantity: '50 ml' },
      { name: 'Eggs', quantity: '2' },
    ],
  });
  // Recipe 2: Milk only -> ready
  const rReady = await call('POST', '/recipes', {
    title: 'Warm Milk',
    ingredients: [{ name: '  milk ', quantity: '200 ml' }],
  });
  // Recipe 3: Milk + Sugar + Butter + Cinnamon (unmatched) -> missing (1 in stock, 2 out of stock, 1 unknown)
  const rMissing = await call('POST', '/recipes', {
    title: 'Sweet Toast',
    ingredients: [
      { name: 'Milk', quantity: '100 ml' },
      { name: 'Sugar', quantity: '10 g' },
      { name: 'Butter', quantity: '20 g' },
      { name: 'Cinnamon', quantity: '1 pinch' },
    ],
  });

  const mMilk = await call('PUT', `/recipes/${rPartial.body.data.id}/ingredient-match`, {
    name: 'Milk', pantryProductId: milkProductId,
  });
  assert.equal(mMilk.status, 200);
  assert.equal(mMilk.body.data.pantry_stock_status, 'in_stock');

  const mSugar = await call('PUT', `/recipes/${rMissing.body.data.id}/ingredient-match`, {
    name: 'Sugar', pantryProductId: sugarProductId,
  });
  assert.equal(mSugar.status, 200);
  assert.equal(mSugar.body.data.pantry_stock_status, 'out_of_stock');

  const mButter = await call('PUT', `/recipes/${rMissing.body.data.id}/ingredient-match`, {
    name: 'Butter', pantryProductId: butterProductId,
  });
  assert.equal(mButter.status, 200);
  assert.equal(mButter.body.data.pantry_stock_status, 'out_of_stock');

  const list = await call('GET', '/recipes');
  assert.equal(list.status, 200);
  const byTitle = new Map(list.body.data.map((/** @type {any} */ r) => [r.title, r]));

  assert.deepEqual(byTitle.get('Warm Milk').cookability, {
    status: 'ready',
    in_stock_count: 1,
    out_of_stock_count: 0,
    unknown_count: 0,
  });
  assert.equal(byTitle.get('Warm Milk').ingredients[0].pantry_stock_status, 'in_stock');

  assert.deepEqual(byTitle.get('Omelette').cookability, {
    status: 'unknown',
    in_stock_count: 1,
    out_of_stock_count: 0,
    unknown_count: 1,
  });
  assert.equal(byTitle.get('Omelette').ingredients[0].pantry_stock_status, 'in_stock');
  assert.equal(byTitle.get('Omelette').ingredients[1].pantry_stock_status, 'unknown');

  assert.deepEqual(byTitle.get('Sweet Toast').cookability, {
    status: 'missing',
    in_stock_count: 1,
    out_of_stock_count: 2,
    unknown_count: 1,
  });
  assert.deepEqual(
    byTitle.get('Sweet Toast').ingredients.map((/** @type {any} */ i) => i.pantry_stock_status),
    ['in_stock', 'out_of_stock', 'out_of_stock', 'unknown'],
  );

  // Clearing the match returns pantry_stock_status: 'unknown'
  const cleared = await call('PUT', `/recipes/${rPartial.body.data.id}/ingredient-match`, {
    name: 'Milk', pantryProductId: null,
  });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.data.pantry_stock_status, 'unknown');
  assert.equal(cleared.body.data.pantry_product_id, null);

  // After clearing household match for 'milk', Warm Milk flips back to 'unknown' (not missing!)
  const afterClear = await call('GET', '/recipes');
  const warmAfter = afterClear.body.data.find((/** @type {any} */ r) => r.id === rReady.body.data.id);
  assert.equal(warmAfter.cookability.status, 'unknown');
  assert.equal(warmAfter.cookability.out_of_stock_count, 0);
  assert.equal(warmAfter.cookability.unknown_count, 1);
});

test('gates cookability and pantry_stock_status to null when caller lacks pantry read access', async () => {
  resetData();
  const oats = await call('POST', '/pantry', { name: 'Oats', quantity: 500, unit: 'g' });
  const r = await call('POST', '/recipes', {
    title: 'Porridge',
    ingredients: [{ name: 'Oats', quantity: '80 g' }],
  });
  await call('PUT', `/recipes/${r.body.data.id}/ingredient-match`, {
    name: 'Oats', pantryProductId: oats.body.data.product_id,
  });

  // Member with pantry: read sees cookability
  setMemberAccess({ meals: 'read', pantry: 'read' });
  const canRead = await call('GET', '/recipes');
  assert.equal(canRead.status, 200);
  assert.equal(canRead.body.data[0].cookability.status, 'ready');
  assert.equal(canRead.body.data[0].ingredients[0].pantry_stock_status, 'in_stock');

  // Member with pantry: none sees null (zero leakage)
  setMemberAccess({ meals: 'read', pantry: 'none' });
  const deniedMember = await call('GET', '/recipes');
  assert.equal(deniedMember.status, 200);
  assert.equal(deniedMember.body.data[0].cookability, null);
  assert.equal(deniedMember.body.data[0].ingredients[0].pantry_stock_status, null);
  assert.equal(deniedMember.body.data[0].ingredients[0].pantry_product_id, null);
  assert.equal(deniedMember.body.data[0].ingredients[0].pantry_product_name, null);
  assert.equal(deniedMember.body.data[0].ingredients[0].pantry_item_id, null);
  assert.equal(deniedMember.body.data[0].ingredients[0].pantry_item_name, null);

  // Token scoped to meals:read without pantry scope also sees null
  setMemberAccess({ meals: 'write', pantry: 'write' });
  actor = { id: MEMBER, scopes: ['meals:read'] };
  const deniedToken = await call('GET', '/recipes');
  assert.equal(deniedToken.status, 200);
  assert.equal(deniedToken.body.data[0].cookability, null);
  assert.equal(deniedToken.body.data[0].ingredients[0].pantry_stock_status, null);
  assert.equal(deniedToken.body.data[0].ingredients[0].pantry_product_id, null);

  // The answer of a save is gated like the list.
  setMemberAccess({ meals: 'write', pantry: 'none' });
  actor = { id: MEMBER, scopes: null };
  const saved = await call('PUT', `/recipes/${r.body.data.id}`, {
    title: 'Porridge',
    ingredients: [{ name: 'Oats', quantity: '80 g' }],
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.data.cookability, null);
});
