/**
 * Test: CSV recipe import, server side (#2882)
 * Run: node --test test/test-recipe-import-routes.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';

const dbmod = await import('../server/db.js');
const { default: recipesRouter } = await import('../server/routes/recipes.js');
const { default: idempotency } = await import('../server/middleware/idempotency.js');
const { moduleAccessVerdict } = await import('../server/authorize/index.ts');
const { sessionModuleAccessRequirement } = await import('../server/scopes.js');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const { parseIngredientAmount } = await import('../server/services/pantry-take.js');
const db = dbmod.get();

const addUser = (/** @type {string} */ name) => Number(db.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, 'x', 'member')`).run(name, name).lastInsertRowid);
const FIRST = addUser('first');
const SECOND = addUser('second');

let actor = FIRST;
const app = express();
app.use(express.json({ limit: '7mb' }));
app.use(defaultEmptyBody);
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => { req.authUserId = actor; req.authRole = 'member'; req.session = { userId: actor, role: 'member' }; next(); });
app.use('/api/v1', idempotency);
app.use('/api/v1/recipes', recipesRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((/** @type {(url: string) => void} */ r) => server.on('listening', () => r(`http://127.0.0.1:${/** @type {{ port: number }} */ (server.address()).port}`)));
test.after(() => server.close());

/** @param {any} body @param {Record<string, string>} [headers] */
async function call(body, headers = {}) {
  const res = await fetch(`${baseUrl}/api/v1/recipes/import`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json(), headers: res.headers };
}

const recipe = (/** @type {number} */ row, /** @type {string} */ title, extra = {}) => ({ row, title, ingredients: [], ...extra });
const run = (/** @type {any[]} */ recipes, extra = {}) => call({ dry_run: false, on_duplicate: 'skip', recipes, ...extra });
const byTitle = (/** @type {string} */ title) => /** @type {any[]} */ ( db.prepare('SELECT * FROM recipes WHERE title = ?').all(title));
const ingredientsOf = (/** @type {number | bigint} */ id) => db.prepare('SELECT name, quantity, category FROM recipe_ingredients WHERE recipe_id = ? ORDER BY id').all(id);
const count = () => /** @type {any} */ (db.prepare('SELECT COUNT(*) AS n FROM recipes').get()).n;
const actions = (/** @type {any} */ res) => res.body.data.rows.map((/** @type {any} */ r) => [r.row, r.action, r.problem ?? null]);

test('a preview writes nothing and says what would happen to each row', async () => {
  const before = count();
  const res = await run([
    recipe(2, 'Preview Soup', { servings: '4', ingredients: [{ name: 'leek', quantity: '2' }] }),
    recipe(3, ''),
    recipe(4, 'Bad servings', { servings: '4-6' }),
  ], { dry_run: true });
  assert.equal(res.status, 200);
  assert.deepEqual(actions(res), [[2, 'create', null], [3, 'error', 'title_missing'], [4, 'error', 'servings']]);
  assert.deepEqual(res.body.data.counts, { create: 1, rename: 0, overwrite: 0, skip: 0, error: 2 });
  assert.equal(count(), before);
});

test('an import writes the good rows with every field and leaves the failed ones out', async () => {
  const res = await run([
    recipe(2, 'Leek Soup', {
      servings: '4 Portionen', preparation: '1. Cut\n2. Cook', notes: 'Winter', recipe_url: 'https://example.org/leek',
      meal_types: ['dinner'], ingredients: [{ name: 'leek', quantity: '2' }, { name: 'salt' }],
    }),
    recipe(3, 'Broken', { servings: 'many' }),
  ]);
  assert.equal(res.status, 200);
  assert.equal(byTitle('Broken').length, 0);
  const [soup] = byTitle('Leek Soup');
  assert.deepEqual(
    [soup.servings, soup.preparation, soup.notes, soup.recipe_url, soup.meal_types, soup.created_by],
    [4, '1. Cut\n2. Cook', 'Winter', 'https://example.org/leek', 'dinner', FIRST],
  );
  assert.deepEqual(ingredientsOf(soup.id), [
    { name: 'leek', quantity: '2', category: 'Sonstiges' }, { name: 'salt', quantity: null, category: 'Sonstiges' },
  ]);
});

test('text that looks like HTML or a formula stays as written, a non-web link is kept as note text', async () => {
  const res = await run([recipe(2, '=HYPERLINK("x") <b>Cake</b>', {
    notes: '<img src=x onerror=alert(1)>tasty', preparation: '+ 2 eggs\nbake <to taste>',
    recipe_url: 'javascript:alert(1)', ingredients: [{ name: '@flour <fine>', quantity: '-1' }],
    extra: ['Category: Dessert'],
  })]);
  assert.deepEqual(res.body.data.rows[0].warnings, ['link_in_notes', 'extra_in_notes']);
  const [cake] = byTitle('=HYPERLINK("x") <b>Cake</b>');
  assert.equal(cake.recipe_url, null);
  assert.equal(cake.notes, '<img src=x onerror=alert(1)>tasty\nCategory: Dessert\njavascript:alert(1)');
  assert.equal(cake.preparation, '+ 2 eggs\nbake <to taste>');
  assert.deepEqual(ingredientsOf(cake.id), [{ name: '@flour <fine>', quantity: '-1', category: 'Sonstiges' }]);
});

test('an existing name is skipped by default, for every member of the household', async () => {
  actor = SECOND;
  const res = await run([recipe(2, '  leek   SOUP ')]);
  assert.deepEqual(actions(res), [[2, 'skip', 'exists']]);
  assert.equal(byTitle('Leek Soup').length, 1);
  actor = FIRST;
});

test('rename picks a free name, also against the other rows of the file', async () => {
  const res = await run([recipe(2, 'Leek Soup'), recipe(3, 'Leek Soup')], { on_duplicate: 'rename' });
  assert.deepEqual(res.body.data.rows.map((/** @type {any} */ r) => r.new_title), ['Leek Soup (2)', 'Leek Soup (3)']);
  assert.equal(byTitle('Leek Soup (3)').length, 1);
});

test('a name twice in the file is imported once unless renaming', async () => {
  const res = await run([recipe(2, 'Twin'), recipe(3, 'twin')]);
  assert.deepEqual(actions(res), [[2, 'create', null], [3, 'skip', 'twice_in_file']]);
});

test('overwrite replaces what the file fills and keeps id, photo, meal plan link and shopping categories', async () => {
  const [soup] = byTitle('Leek Soup');
  db.prepare('UPDATE recipes SET image_data = ? WHERE id = ?').run('data:image/png;base64,AAAA', soup.id);
  db.prepare("UPDATE recipe_ingredients SET category = 'Obst & Gemüse' WHERE recipe_id = ? AND name = 'leek'").run(soup.id);
  const meal = db.prepare("INSERT INTO meals (date, meal_type, title, recipe_id, created_by) VALUES ('2026-12-24', 'dinner', 'Leek Soup', ?, ?)").run(soup.id, FIRST).lastInsertRowid;
  const res = await run([recipe(2, 'leek soup', { notes: 'New note', ingredients: [{ name: 'Leek', quantity: '3' }] })], { on_duplicate: 'overwrite' });
  assert.deepEqual(actions(res), [[2, 'overwrite', null]]);
  const after = /** @type {any} */ (db.prepare('SELECT * FROM recipes WHERE id = ?').get(soup.id));
  assert.deepEqual(
    [after.title, after.notes, after.preparation, after.servings, after.meal_types, after.image_data],
    ['Leek Soup', 'New note', '1. Cut\n2. Cook', 4, 'dinner', 'data:image/png;base64,AAAA'],
  );
  assert.deepEqual(ingredientsOf(soup.id), [{ name: 'Leek', quantity: '3', category: 'Obst & Gemüse' }]);
  assert.equal(/** @type {any} */ (db.prepare('SELECT recipe_id FROM meals WHERE id = ?').get(meal)).recipe_id, soup.id);
});

test('overwrite leaves a mirrored recipe and an ambiguous name alone', async () => {
  const account = db.prepare("INSERT INTO recipe_provider_accounts (provider, name, base_url, api_token, created_by) VALUES ('mealie', 'm', 'https://m.example', 't', ?)").run(FIRST).lastInsertRowid;
  db.prepare("INSERT INTO recipes (title, created_by, provider_account_id, provider_recipe_id) VALUES ('Mirrored', ?, ?, 'x')").run(FIRST, account);
  db.prepare("INSERT INTO recipes (title, created_by) VALUES ('Double', ?), ('Double', ?)").run(FIRST, FIRST);
  const res = await run([recipe(2, 'Mirrored', { notes: 'n' }), recipe(3, 'Double', { notes: 'n' })], { on_duplicate: 'overwrite' });
  assert.deepEqual(actions(res), [[2, 'skip', 'mirrored'], [3, 'skip', 'ambiguous']]);
});

test('overwrite adds leftover text to the stored notes instead of replacing them', async () => {
  db.prepare("INSERT INTO recipes (title, notes, created_by) VALUES ('Stock', 'Grandma swears by it', ?)").run(FIRST);
  const again = [recipe(2, 'Stock', { extra: ['Category: Dessert'] })];
  await run(again, { on_duplicate: 'overwrite' });
  await run(again, { on_duplicate: 'overwrite' });
  assert.equal(byTitle('Stock')[0].notes, 'Grandma swears by it\nCategory: Dessert');
});

test('an import that would overwrite a recipe the preview did not name is refused as a whole', async () => {
  const rows = [recipe(2, 'Late Arrival', { notes: 'from the file' }), recipe(3, 'Never written')];
  const preview = await run(rows, { dry_run: true, on_duplicate: 'overwrite' });
  assert.deepEqual(actions(preview), [[2, 'create', null], [3, 'create', null]]);
  db.prepare("INSERT INTO recipes (title, notes, created_by) VALUES ('Late Arrival', 'by the other member', ?)").run(SECOND);
  const res = await run(rows, { on_duplicate: 'overwrite', expected_overwrite: [] });
  assert.equal(res.status, 409);
  assert.equal(res.body.reason, 'recipes_import_changed');
  assert.equal(byTitle('Late Arrival')[0].notes, 'by the other member');
  assert.equal(byTitle('Never written').length, 0);
  const seen = await run(rows, { dry_run: true, on_duplicate: 'overwrite' });
  const ok = await run(rows, { on_duplicate: 'overwrite', expected_overwrite: seen.body.data.rows.flatMap((/** @type {any} */ r) => r.recipe_id ?? []) });
  assert.equal(ok.status, 200);
  assert.equal(byTitle('Late Arrival')[0].notes, 'from the file');
});

test('imported amounts work with taking from the pantry', async () => {
  await run([recipe(2, 'Pantry check', { ingredients: [{ name: 'flour', quantity: '1,5 kg' }, { name: 'milk', quantity: '1 1/2 l' }] })]);
  const parsed = ingredientsOf(byTitle('Pantry check')[0].id).map((/** @type {any} */ i) => parseIngredientAmount(i.quantity));
  assert.deepEqual(parsed, [{ amount: 1.5, unit: 'kg' }, { amount: 1.5, unit: 'l' }]);
});

test('a repeated request with the same key imports once', async () => {
  const body = { dry_run: false, on_duplicate: 'rename', recipes: [recipe(2, 'Once')] };
  const first = await call(body, { 'Idempotency-Key': 'import-once' });
  const again = await call(body, { 'Idempotency-Key': 'import-once' });
  assert.equal(again.headers.get('idempotent-replayed'), 'true');
  assert.deepEqual(again.body, first.body);
  assert.equal(byTitle('Once').length, 1);
  assert.equal(byTitle('Once (2)').length, 0);
});

test('a failure in the middle leaves nothing behind', async () => {
  db.exec("CREATE TRIGGER import_boom BEFORE INSERT ON recipes WHEN NEW.title = 'Boom' BEGIN SELECT RAISE(ABORT, 'boom'); END");
  const res = await run([recipe(2, 'Before boom'), recipe(3, 'Boom')]);
  db.exec('DROP TRIGGER import_boom');
  assert.equal(res.status, 500);
  assert.equal(byTitle('Before boom').length, 0);
});

test('the limits answer with their own reason, and long fields fail only their row', async () => {
  const many = await run(Array.from({ length: 1001 }, (_, i) => recipe(i + 2, `n${i}`)));
  assert.equal(many.status, 400);
  assert.equal(many.body.reason, 'recipes_import_too_many_rows');
  const big = await run(Array.from({ length: 150 }, (_, i) => recipe(i + 2, `big${i}`, { preparation: 'x'.repeat(19_000) })));
  assert.equal(big.status, 400);
  assert.equal(big.body.reason, 'recipes_import_too_large');
  const long = await run([
    recipe(2, 't'.repeat(201)),
    recipe(3, 'Too many', { ingredients: Array.from({ length: 201 }, () => ({ name: 'a' })) }),
    recipe(4, 'Long ingredient', { ingredients: [{ name: 'a'.repeat(201) }] }),
    recipe(5, 'Fine'),
  ], { dry_run: true });
  assert.deepEqual(actions(long), [[2, 'error', 'title_long'], [3, 'error', 'ingredients_many'], [4, 'error', 'ingredient_long'], [5, 'create', null]]);
});

test('only an account that may write recipes reaches the import', () => {
  const { moduleKey, access } = sessionModuleAccessRequirement('/recipes/import', 'POST');
  assert.deepEqual(/** @type {const} */ (['write', 'read', 'none']).map((level) => moduleAccessVerdict({ meals: level }, moduleKey, access)), ['allow', 'read-only', 'none']);
});

test('200 recipes import quickly', async (t) => {
  const recipes = Array.from({ length: 200 }, (_, i) => recipe(i + 2, `Bulk ${i}`, {
    preparation: 'Stir. '.repeat(50), ingredients: Array.from({ length: 10 }, (__, j) => ({ name: `item ${j}`, quantity: `${j} g` })),
  }));
  const start = performance.now();
  const res = await run(recipes);
  const ms = performance.now() - start;
  t.diagnostic(`200 recipes with 2000 ingredients: ${ms.toFixed(0)} ms`);
  assert.equal(res.body.data.counts.create, 200);
  assert.ok(ms < 5000, `${ms} ms`);
});
