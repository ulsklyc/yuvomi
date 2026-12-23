/**
 * Modul: Aus dem Vorrat nehmen (Rezept -> Vorrat)
 * Zweck: POST /recipes/:id/take-from-pantry zieht die Zutaten eines Rezepts vom
 *        Vorrat ab - nur ueber bestaetigte Zuordnungen, nur mit rechenbarer
 *        Menge und passender Einheit, nie unter 0 (dann `short`). Dazu das
 *        Rueckgaengig POST /pantry/take/undo und die Einheitenlese in
 *        public/shared/pantry-units.ts bzw. server/services/pantry-take.js.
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
const { default: idempotencyMiddleware } = await import('../server/middleware/idempotency.js');
const { resolvePermissions, buildSessionModuleAccess } = await import('../server/authorize/index.ts');
const { ingredientMatchKey } = await import('../public/shared/ingredient-match-key.ts');
const { pantryUnitFromText, ingredientAmountInPantryUnit } = await import('../public/shared/pantry-units.ts');
const { parseIngredientAmount, neededFromPantry } = await import('../server/services/pantry-take.js');
const { assignPantryProduct } = await import('../server/services/pantry-products.js');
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
// Wie server/index.js: die Idempotenz gilt fuer ganz /api/v1, nach der Anmeldung.
app.use('/api/v1', idempotencyMiddleware);
app.use('/api/v1/recipes', recipesRouter);
app.use('/api/v1/pantry', pantryRouter);
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}`)));
test.after(() => { server.close(); });

/**
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 * @param {Record<string, string>} [extraHeaders]
 */
async function call(method, path, body, extraHeaders = {}) {
  /** @type {Record<string, string>} */
  const headers = { ...extraHeaders };
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* leer */ }
  return { status: res.status, body: json, headers: res.headers };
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
 * Eine Charge, eingeordnet in ihr Produkt wie bei jedem Schreibweg der Routen.
 * @param {string} name
 * @param {number} quantity
 * @param {string} unit
 * @param {string | null} [expiresOn]
 */
function seedPantry(name, quantity, unit, expiresOn = null) {
  const id = Number(db.prepare('INSERT INTO pantry_items (name, quantity, unit, expires_on, created_by) VALUES (?, ?, ?, ?, ?)')
    .run(name, quantity, unit, expiresOn, U).lastInsertRowid);
  assignPantryProduct(db, id, { userId: U });
  return id;
}

/**
 * Ein Rezept mit Zutaten; `pantry` ordnet eine Zutat dem Produkt dieser Charge
 * zu (pantry_product_matches, #1448 Teil 4: die Zuordnung nennt ein Produkt).
 * @param {{ name: string, quantity: string | null, pantry?: number }[]} ingredients
 */
function seedRecipe(ingredients) {
  const id = Number(db.prepare('INSERT INTO recipes (title, servings, created_by) VALUES (?, 2, ?)').run('Kuchen', U).lastInsertRowid);
  const ins = db.prepare('INSERT INTO recipe_ingredients (recipe_id, name, quantity, category) VALUES (?, ?, ?, ?)');
  const match = db.prepare(`
    INSERT OR REPLACE INTO pantry_product_matches (ingredient_key, product_id, confirmed_by)
    VALUES (?, (SELECT product_id FROM pantry_items WHERE id = ?), ?)
  `);
  for (const ing of ingredients) {
    ins.run(id, ing.name, ing.quantity, 'Sonstiges');
    if (ing.pantry) match.run(ingredientMatchKey(ing.name), ing.pantry, U);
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
  // #3317: VULGAR_FRACTIONS hier muss dieselben 18 Zeichen wie
  // utils/scale-quantity.ts kennen, sonst liest "Aus Vorrat nehmen" bei
  // Faktor 1 eine Menge als no_amount, die der Portionen-Skalierer schon
  // konnte.
  assert.deepEqual(parseIngredientAmount('⅜ l'), { amount: 0.375, unit: 'l' });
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

test('a match names a product: its batches are taken, the one that expires first first', async () => {
  asMember({});
  // Die aelteste Zeile ist leer (die erste Packung ist aufgebraucht), die
  // beiden anderen haben Bestand - die mit dem frueheren MHD geht zuerst.
  const empty = seedPantry('Haferflocken', 0, 'g', '2026-01-01');
  const later = seedPantry('Haferflocken', 500, 'g', '2027-06-01');
  const sooner = seedPantry('Haferflocken', 300, 'g', '2027-01-01');
  const undated = seedPantry('Haferflocken', 1000, 'g');
  const recipeId = seedRecipe([{ name: 'Haferflocken', quantity: '600 g', pantry: later }]);

  const res = await call('POST', `/recipes/${recipeId}/take-from-pantry`, {});
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(qty(empty), 0);
  assert.equal(qty(sooner), 0);
  assert.equal(qty(later), 200);
  assert.equal(qty(undated), 1000, 'a batch without a best-before date comes last');
  const [entry] = res.body.data.taken;
  assert.equal(entry.short, false, 'enough across the batches is not short');
  assert.equal(entry.quantity_taken, 600);
  assert.equal(entry.remaining, 1200);
  assert.equal(entry.pantry_product_name, 'Haferflocken');
  assert.deepEqual(res.body.data.changes, [
    { pantry_item_id: sooner, quantity_taken: 300 },
    { pantry_item_id: later, quantity_taken: 300 },
  ]);

  const undo = await call('POST', '/pantry/take/undo', { changes: res.body.data.changes });
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  assert.equal(qty(sooner), 300);
  assert.equal(qty(later), 500);
});

test('a product short across all its batches: every batch at 0, and the ingredient is short', async () => {
  asMember({});
  const a = seedPantry('Kichererbsen', 1, 'can', '2027-02-01');
  const b = seedPantry('Kichererbsen', 1, 'can');
  const recipeId = seedRecipe([{ name: 'Kichererbsen', quantity: '3 Dosen', pantry: a }]);
  const res = await call('POST', `/recipes/${recipeId}/take-from-pantry`, {});
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(qty(a), 0);
  assert.equal(qty(b), 0);
  const [entry] = res.body.data.taken;
  assert.equal(entry.short, true);
  assert.equal(entry.quantity_taken, 2);
  assert.equal(entry.remaining, 0);
});

test('a batch whose unit is not the product\'s is left alone, never converted by guess', async () => {
  asMember({});
  const own = seedPantry('Linsen', 300, 'g', '2027-03-01');
  // Nach assignPantryProduct kann es das nicht geben (Name UND Einheit machen
  // das Produkt); eine Zeile von Hand oder aus alter Zeit soll trotzdem nicht
  // als Gramm gelesen werden.
  const foreign = seedPantry('Linsen', 5, 'pcs', '2027-01-01');
  db.prepare('UPDATE pantry_items SET product_id = (SELECT product_id FROM pantry_items WHERE id = ?) WHERE id = ?').run(own, foreign);
  const recipeId = seedRecipe([{ name: 'Linsen', quantity: '200 g', pantry: own }]);
  const res = await call('POST', `/recipes/${recipeId}/take-from-pantry`, {});
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(qty(foreign), 5, 'the batch in another unit is untouched');
  assert.equal(qty(own), 100);
  assert.equal(res.body.data.taken[0].remaining, 100, 'remaining counts the product\'s unit only');
});

test('fractional batches: the hundredths add up, no float rest makes "enough" short', async () => {
  asMember({});
  // Je Fall: Chargen (in Ablaufreihenfolge) und der Bedarf, der sie genau aufbraucht.
  const cases = [
    { name: 'Hefe A', batches: [0.33, 0.34], need: '0,67 kg' },
    { name: 'Hefe B', batches: [0.1, 0.2], need: '0,3 kg' },
    { name: 'Hefe C', batches: [0.07, 0.07, 0.07, 0.07, 0.07, 0.07, 0.07, 0.07, 0.07, 0.07], need: '0,7 kg' },
    { name: 'Hefe D', batches: [1.15, 2.3, 0.01], need: '3,46 kg' },
  ];
  for (const c of cases) {
    const ids = c.batches.map((q, i) => seedPantry(c.name, q, 'kg', `2027-0${i % 9 + 1}-01`));
    const recipeId = seedRecipe([{ name: c.name, quantity: c.need, pantry: ids[0] }]);
    const res = await call('POST', `/recipes/${recipeId}/take-from-pantry`, {});
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const [entry] = res.body.data.taken;
    assert.equal(entry.short, false, `${c.name}: exactly enough is not short`);
    assert.equal(entry.remaining, 0, `${c.name}: nothing left`);
    for (const id of ids) assert.equal(qty(id), 0, `${c.name}: batch ${id} used up`);
    const sumHundredths = res.body.data.changes.reduce((/** @type {number} */ n, /** @type {any} */ ch) => n + Math.round(ch.quantity_taken * 100), 0);
    assert.equal(sumHundredths, Math.round(entry.quantity_taken * 100), `${c.name}: changes add up to what was taken`);
    assert.equal(Math.round(entry.quantity_taken * 100), Math.round(c.batches.reduce((a, b) => a + b, 0) * 100));
  }
});

test('an amount that rounds to 0 is skipped as no_amount, not taken as nothing', async () => {
  asMember({});
  const salt = seedPantry('Meersalz', 500, 'g');
  const recipeId = seedRecipe([{ name: 'Meersalz', quantity: '0,004 g', pantry: salt }]);
  const res = await call('POST', `/recipes/${recipeId}/take-from-pantry`, {});
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.data.taken, []);
  assert.deepEqual(res.body.data.skipped, [{ name: 'Meersalz', reason: 'no_amount' }]);
  assert.equal(qty(salt), 500);
});

test('reminders across batches: an emptied batch loses its best-before reminder, the undo brings it back', async () => {
  asMember({});
  const first = seedPantry('Joghurt', 2, 'pcs', '2027-05-01');
  const second = seedPantry('Joghurt', 4, 'pcs', '2027-06-01');
  const reminder = (/** @type {number} */ id) => db.prepare(
    "SELECT COUNT(*) AS n FROM reminders WHERE entity_type = 'pantry_item' AND entity_id = ?",
  ).get(id).n;
  const recipeId = seedRecipe([{ name: 'Joghurt', quantity: '3', pantry: first }]);
  const res = await call('POST', `/recipes/${recipeId}/take-from-pantry`, {});
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(qty(first), 0);
  assert.equal(qty(second), 3);
  assert.equal(reminder(first), 0, 'used up: no reminder');
  assert.equal(reminder(second), 1, 'still there: the reminder stays');

  const undo = await call('POST', '/pantry/take/undo', { changes: res.body.data.changes });
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  assert.equal(reminder(first), 1, 'back in stock: the reminder is due again');
  assert.equal(reminder(second), 1);
});

test('Codex P2: a grouped amount ("1,000 g", "1.000 g") is ambiguous and skipped, never read as 1', async () => {
  assert.equal(parseIngredientAmount('1,000 g'), null);
  assert.equal(parseIngredientAmount('1.000 g'), null);
  assert.equal(parseIngredientAmount('2.500.000 g'), null);
  // Kein Tausender-Muster: unveraendert lesbar.
  assert.deepEqual(parseIngredientAmount('1,5 kg'), { amount: 1.5, unit: 'kg' });
  assert.deepEqual(parseIngredientAmount('0,250 kg'), { amount: 0.25, unit: 'kg' });
  assert.deepEqual(parseIngredientAmount('1000 g'), { amount: 1000, unit: 'g' });

  asMember({});
  const sugar = seedPantry('Puderzucker', 2000, 'g');
  const recipeId = seedRecipe([{ name: 'Puderzucker', quantity: '1,000 g', pantry: sugar }]);
  const res = await call('POST', `/recipes/${recipeId}/take-from-pantry`, {});
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.data.skipped, [{ name: 'Puderzucker', reason: 'no_amount' }]);
  assert.equal(qty(sugar), 2000, 'nothing taken by guess');
});

test('Codex P2: Arabic separators are unambiguous - "١٫٢٥٠ l" is 1.25 l, "١٬٢٥٠ g" is 1250 g', async () => {
  assert.deepEqual(parseIngredientAmount('١٫٢٥٠ l'), { amount: 1.25, unit: 'l' });
  assert.deepEqual(parseIngredientAmount('١٬٢٥٠ g'), { amount: 1250, unit: 'g' });
  // Fremde Ziffern mit einem ASCII-Trenner bleiben mehrdeutig.
  assert.equal(parseIngredientAmount('١,٢٥٠ g'), null);

  asMember({});
  const milk = seedPantry('Ayran', 2, 'l');
  const recipeId = seedRecipe([{ name: 'Ayran', quantity: '١٫٢٥٠ l', pantry: milk }]);
  const res = await call('POST', `/recipes/${recipeId}/take-from-pantry`, {});
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.data.skipped, []);
  assert.equal(qty(milk), 0.75);
});

test('a signed amount ("+1,000 g", "-200 g") is no amount and never slips past the grouping check', async () => {
  assert.equal(parseIngredientAmount('+1,000 g'), null);
  assert.equal(parseIngredientAmount('+200 g'), null);
  assert.equal(parseIngredientAmount('-200 g'), null);
  assert.equal(parseIngredientAmount('+½ l'), null);

  asMember({});
  const flour = seedPantry('Dinkelmehl', 2000, 'g');
  const recipeId = seedRecipe([{ name: 'Dinkelmehl', quantity: '+1,000 g', pantry: flour }]);
  const res = await call('POST', `/recipes/${recipeId}/take-from-pantry`, {});
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.data.skipped, [{ name: 'Dinkelmehl', reason: 'no_amount' }]);
  assert.equal(qty(flour), 2000, 'nothing taken by guess');
});

test('Codex P2: a take whose undo would not fit into one request is refused before anything is written', async () => {
  asMember({});
  const LIMIT = 1000;
  const insert = db.prepare('INSERT INTO pantry_items (name, quantity, unit, created_by) VALUES (?, ?, ?, ?)');
  const ids = [];
  for (let i = 0; i <= LIMIT; i += 1) ids.push(Number(insert.run('Teebeutel', 1, 'pcs', U).lastInsertRowid));
  for (const id of ids) assignPantryProduct(db, id, { userId: U });
  const recipeId = seedRecipe([{ name: 'Teebeutel', quantity: `${LIMIT + 1}`, pantry: ids[0] }]);
  const res = await call('POST', `/recipes/${recipeId}/take-from-pantry`, {});
  assert.equal(res.status, 400, JSON.stringify(res.body));
  assert.equal(res.body.reason, 'pantry_take_too_large');
  assert.equal(res.body.params?.limit, LIMIT);
  assert.equal(qty(ids[0]), 1, 'nothing written');
  assert.equal(qty(ids[LIMIT]), 1);

  // Bis zur Grenze passt das Undo in eine Anfrage.
  db.prepare('UPDATE pantry_items SET quantity = 0 WHERE id = ?').run(ids[LIMIT]);
  const ok = await call('POST', `/recipes/${recipeId}/take-from-pantry`, {});
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.data.changes.length, LIMIT);
  const undo = await call('POST', '/pantry/take/undo', { changes: ok.body.data.changes });
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  assert.equal(undo.body.data.restored, LIMIT);
});

test('Codex P2: tube, roll, box and portion (#3306) count like the other counting units', async () => {
  for (const unit of ['tube', 'roll', 'box', 'portion']) {
    assert.equal(ingredientAmountInPantryUnit(2, '', unit), 2, `a bare number counts ${unit}`);
    assert.equal(ingredientAmountInPantryUnit(1, unit, unit), 1, `"1 ${unit}" is ${unit}`);
  }
  assert.deepEqual(pantryUnitFromText('Tuben'), { unit: 'tube', factor: 1 });
  assert.deepEqual(pantryUnitFromText('Rollen'), { unit: 'roll', factor: 1 });
  assert.deepEqual(pantryUnitFromText('Schachteln'), { unit: 'box', factor: 1 });
  assert.deepEqual(pantryUnitFromText('Portionen'), { unit: 'portion', factor: 1 });
  assert.equal(ingredientAmountInPantryUnit(1, 'Rolle', 'pcs'), null, 'a roll is no piece');

  asMember({});
  const soup = seedPantry('Gemüsesuppe', 4, 'portion');
  const recipeId = seedRecipe([{ name: 'Gemüsesuppe', quantity: '2 Portionen', pantry: soup }]);
  const res = await call('POST', `/recipes/${recipeId}/take-from-pantry`, {});
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.data.skipped, []);
  assert.equal(qty(soup), 2);
});

test('#3288: a retry with the same Idempotency-Key answers the first take and takes nothing again', async () => {
  asMember({});
  const pasta = seedPantry('Spaghetti', 500, 'g');
  const recipeId = seedRecipe([{ name: 'Spaghetti', quantity: '200 g', pantry: pasta }]);
  const key = { 'Idempotency-Key': 'take-3288-retry' };

  const first = await call('POST', `/recipes/${recipeId}/take-from-pantry`, {}, key);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(qty(pasta), 300);

  // Die Antwort ging verloren, der Browser schickt denselben Versuch noch einmal.
  const retry = await call('POST', `/recipes/${recipeId}/take-from-pantry`, {}, key);
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  assert.equal(retry.headers.get('idempotent-replayed'), 'true');
  assert.deepEqual(retry.body, first.body, 'the first answer, with the changes the undo needs');
  assert.equal(qty(pasta), 300, 'taken once, not twice');

  const undo = await call('POST', '/pantry/take/undo', { changes: retry.body.data.changes });
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  assert.equal(qty(pasta), 500);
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
