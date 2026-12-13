/**
 * Modul: Aus dem Vorrat nehmen (Rezept -> Vorrat)
 * Zweck: POST /recipes/:id/take-from-pantry zieht die Zutaten eines Rezepts vom
 *        Vorrat ab - nur ueber bestaetigte Zuordnungen, nur mit rechenbarer
 *        Menge und passender Einheit, nie unter 0 (dann `short`). Dazu das
 *        Rueckgaengig POST /pantry/take/undo und die Einheitenlese in
 *        public/shared/pantry-units.js bzw. server/services/pantry-take.js.
 * Ausfuehren: npm run test:recipe-take-from-pantry
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';

const dbmod = await import('../server/db.js');
const { default: recipesRouter } = await import('../server/routes/recipes.js');
const { default: pantryRouter } = await import('../server/routes/pantry.js');
const { resolvePermissions, buildSessionModuleAccess } = await import('../server/authorize/index.ts');
const { ingredientMatchKey } = await import('../public/shared/ingredient-match-key.js');
const { pantryUnitFromText, ingredientAmountInPantryUnit } = await import('../public/shared/pantry-units.js');
const { parseIngredientAmount, neededFromPantry } = await import('../server/services/pantry-take.js');
const db = dbmod.get();

const U = Number(db.prepare(`
  INSERT INTO users (username, display_name, password_hash, role, family_role)
  VALUES ('cook', 'Cook', 'x', 'member', 'parent')
`).run().lastInsertRowid);

/** @type {{ scopes: string[] | null }} */
let actor = { scopes: null };
const app = express();
app.use(express.json());
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
  const user = db.prepare('SELECT id, role, family_role FROM users WHERE id = ?').get(U);
  req.authUserId = user.id;
  req.authRole = user.role;
  req.session = { userId: user.id, role: user.role };
  req.authScopes = actor.scopes;
  req.sessionModuleAccess = buildSessionModuleAccess(resolvePermissions(db, user));
  next();
});
app.use('/api/v1/recipes', recipesRouter);
app.use('/api/v1/pantry', pantryRouter);
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}`)));
test.after(() => { server.close(); });

/**
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 */
async function call(method, path, body) {
  const res = await fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* leer */ }
  return { status: res.status, body: json };
}

/** @param {Record<string, string>} modules */
function asMember(modules) {
  db.prepare("DELETE FROM access_permissions WHERE subject_type = 'user' AND subject_id = ?").run(String(U));
  const ins = db.prepare(`
    INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
    VALUES ('user', ?, 'module', ?, ?)
  `);
  for (const [key, level] of Object.entries(modules)) ins.run(String(U), key, level);
}

/**
 * @param {string} name
 * @param {number} quantity
 * @param {string} unit
 */
function seedPantry(name, quantity, unit) {
  return Number(db.prepare('INSERT INTO pantry_items (name, quantity, unit, created_by) VALUES (?, ?, ?, ?)')
    .run(name, quantity, unit, U).lastInsertRowid);
}

/**
 * Ein Rezept mit Zutaten; `pantry` ordnet eine Zutat einer Vorratszeile zu.
 * @param {{ name: string, quantity: string | null, pantry?: number }[]} ingredients
 */
function seedRecipe(ingredients) {
  const id = Number(db.prepare('INSERT INTO recipes (title, servings, created_by) VALUES (?, 2, ?)').run('Kuchen', U).lastInsertRowid);
  const ins = db.prepare('INSERT INTO recipe_ingredients (recipe_id, name, quantity, category) VALUES (?, ?, ?, ?)');
  const match = db.prepare('INSERT INTO recipe_ingredient_pantry_matches (recipe_id, ingredient_key, pantry_item_id, confirmed_by) VALUES (?, ?, ?, ?)');
  for (const ing of ingredients) {
    ins.run(id, ing.name, ing.quantity, 'Sonstiges');
    if (ing.pantry) match.run(id, ingredientMatchKey(ing.name), ing.pantry, U);
  }
  return id;
}

/** @param {number} id */
const qty = (id) => db.prepare('SELECT quantity FROM pantry_items WHERE id = ?').get(id)?.quantity;
/** @param {number} recipeId */
const ingredientIds = (recipeId) => db.prepare('SELECT id FROM recipe_ingredients WHERE recipe_id = ? ORDER BY id').all(recipeId).map((/** @type {any} */ r) => r.id);

test('reading an ingredient quantity: numbers, fractions and written units', () => {
  assert.deepEqual(parseIngredientAmount('200 g'), { amount: 200, unit: 'g' });
  assert.deepEqual(parseIngredientAmount('1,5 kg'), { amount: 1.5, unit: 'kg' });
  assert.deepEqual(parseIngredientAmount('1/2 l'), { amount: 0.5, unit: 'l' });
  assert.deepEqual(parseIngredientAmount('1 1/2 Dosen'), { amount: 1.5, unit: 'Dosen' });
  assert.deepEqual(parseIngredientAmount('½ Flasche'), { amount: 0.5, unit: 'Flasche' });
  assert.equal(parseIngredientAmount('eine Prise'), null);
  assert.equal(parseIngredientAmount(''), null);

  assert.deepEqual(pantryUnitFromText('Gramm'), { unit: 'g', factor: 1 });
  assert.deepEqual(pantryUnitFromText('Dosen à 400 g'), { unit: 'can', factor: 1 });
  assert.deepEqual(pantryUnitFromText('dl'), { unit: 'ml', factor: 100 });
  assert.equal(pantryUnitFromText('EL'), null);

  assert.equal(ingredientAmountInPantryUnit(500, 'g', 'kg'), 0.5);
  assert.equal(ingredientAmountInPantryUnit(2, 'dl', 'l'), 0.2);
  assert.equal(ingredientAmountInPantryUnit(3, '', 'pcs'), 3);
  assert.equal(ingredientAmountInPantryUnit(3, '', 'l'), null, 'a bare number says nothing about litres');
  assert.equal(ingredientAmountInPantryUnit(200, 'g', 'can'), null);

  assert.deepEqual(neededFromPantry('1 EL', 'g'), { reason: 'unit_mismatch' });
  assert.deepEqual(neededFromPantry('nach Geschmack', 'g'), { reason: 'no_amount' });
});

test('takes matched ingredients, sets a short one to 0 and leaves the rest alone', async () => {
  asMember({});
  const flour = seedPantry('Mehl', 1, 'kg');
  const eggs = seedPantry('Eier', 2, 'pcs');
  const milk = seedPantry('Milch', 1, 'l');
  const salt = seedPantry('Salz', 500, 'g');
  const unmatched = seedPantry('Zucker', 1000, 'g');
  const recipeId = seedRecipe([
    { name: 'Mehl', quantity: '250 g', pantry: flour },
    { name: 'Eier', quantity: '3', pantry: eggs },
    { name: 'Milch', quantity: '200 ml', pantry: milk },
    { name: 'Salz', quantity: '1 Prise', pantry: salt },
    { name: 'Zucker', quantity: '100 g' },
  ]);

  const res = await call('POST', `/recipes/${recipeId}/take-from-pantry`, {});
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const { taken, skipped, changes } = res.body.data;

  assert.equal(qty(flour), 0.75);
  assert.equal(qty(eggs), 0, 'not enough eggs: set to 0, not below');
  assert.equal(qty(milk), 0.8);
  assert.equal(qty(salt), 500, 'a pinch cannot be counted - untouched');
  assert.equal(qty(unmatched), 1000, 'no confirmed match - untouched, even with the same name');

  const byName = Object.fromEntries(taken.map((/** @type {any} */ t) => [t.name, t]));
  assert.equal(byName.Eier.short, true);
  assert.equal(byName.Eier.quantity_taken, 2);
  assert.equal(byName.Mehl.short, false);
  assert.equal(byName.Mehl.quantity_taken, 0.25);
  assert.deepEqual(skipped, [
    { name: 'Salz', reason: 'unit_mismatch' },
    { name: 'Zucker', reason: 'not_matched' },
  ]);
  assert.equal(changes.length, 3);

  // Rueckgaengig legt genau das Abgezogene wieder dazu.
  const undo = await call('POST', '/pantry/take/undo', { changes });
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  assert.equal(undo.body.data.restored, 3);
  assert.equal(qty(flour), 1);
  assert.equal(qty(eggs), 2);
  assert.equal(qty(milk), 1);
});

test('two ingredients on one pantry item are taken one after the other', async () => {
  asMember({});
  const butter = seedPantry('Butter', 300, 'g');
  const recipeId = seedRecipe([
    { name: 'Butter (Teig)', quantity: '200 g', pantry: butter },
    { name: 'Butter (Streusel)', quantity: '150 g', pantry: butter },
  ]);
  const res = await call('POST', `/recipes/${recipeId}/take-from-pantry`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(qty(butter), 0);
  assert.deepEqual(res.body.data.taken.map((/** @type {any} */ t) => [t.quantity_taken, t.short]), [[200, false], [100, true]]);
  assert.deepEqual(res.body.data.changes, [{ pantry_item_id: butter, quantity_taken: 300 }]);
});

test('scaled quantities replace the stored ones, and need their ingredient ids', async () => {
  asMember({});
  const rice = seedPantry('Reis', 1000, 'g');
  const recipeId = seedRecipe([{ name: 'Reis', quantity: '200 g', pantry: rice }]);
  const ids = ingredientIds(recipeId);

  const missingIds = await call('POST', `/recipes/${recipeId}/take-from-pantry`, { quantities: ['400 g'] });
  assert.equal(missingIds.status, 400);
  assert.equal(qty(rice), 1000);

  const stale = await call('POST', `/recipes/${recipeId}/take-from-pantry`, { quantities: ['400 g'], ingredientIds: [ids[0] + 999] });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.reason, 'recipes_ingredients_changed');
  assert.equal(qty(rice), 1000);

  const ok = await call('POST', `/recipes/${recipeId}/take-from-pantry`, { quantities: ['400 g'], ingredientIds: ids });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(qty(rice), 600);
});

test('needs write access to the pantry, and the recipe must exist', async () => {
  const oil = seedPantry('Öl', 1, 'l');
  const recipeId = seedRecipe([{ name: 'Öl', quantity: '100 ml', pantry: oil }]);

  asMember({ pantry: 'read' });
  const denied = await call('POST', `/recipes/${recipeId}/take-from-pantry`, {});
  assert.equal(denied.status, 403);
  assert.equal(denied.body.reason, 'cross_module_access');
  assert.equal(qty(oil), 1);

  asMember({});
  const gone = await call('POST', '/recipes/999999/take-from-pantry', {});
  assert.equal(gone.status, 404);
  assert.equal(gone.body.reason, 'recipes_recipe_not_found');
});
