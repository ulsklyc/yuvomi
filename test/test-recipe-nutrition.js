/**
 * Test: per-portion nutrition on a recipe and logging it as eaten (#1327)
 * Purpose: the acceptance points of the ticket against the real routers:
 *   - the eight columns exist and round-trip by name through POST, GET and PUT;
 *   - NULL ("not stated") and 0 stay different in both directions;
 *   - logging 1.5 portions writes 1.5 times the per-portion value;
 *   - the logged row is a copy: a later edit of the recipe does not change it;
 *   - a mirrored recipe refuses the edit with 403;
 *   - logging follows the health module's rights (module gate and care grants).
 * Run: npm run test:recipe-nutrition
 */
import assert from 'node:assert/strict';
import test from 'node:test';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

const dbmod = await import('../server/db.js');
const { default: recipesRouter } = await import('../server/routes/recipes.js');
const { default: healthRouter } = await import('../server/routes/health.js');
const { sessionModuleAccessRequirement } = await import('../server/scopes.js');
const { moduleAccessVerdict } = await import('../server/authorize/index.ts');
const { sendModuleGateRefusal } = await import('../server/middleware/gate-now.js');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const db = dbmod.get();

const addUser = (/** @type {string} */ name) => Number(db.prepare(
  "INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, 'x', 'member')",
).run(name, name).lastInsertRowid);
const ALICE = addUser('alice');
const BOB = addUser('bob');
const CARER = addUser('carer');
db.prepare('INSERT INTO health_care_grants (subject_id, caregiver_id) VALUES (?, ?)').run(BOB, CARER);

let actor = ALICE;
/** The module rights of the acting member, as server/index.js would resolve them. */
/** @type {Record<string, string> | null} */
let rights = null;
/** The scopes of an API token; null is a session. */
/** @type {string[] | null} */
let scopes = null;
const app = express();
app.use(express.json());
app.use(defaultEmptyBody);
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
  req.authUserId = actor;
  req.authRole = 'member';
  req.session = { userId: actor, role: 'member' };
  req.sessionModuleAccess = rights;
  req.authScopes = scopes;
  next();
});
// The module gate of server/index.js, built from the same two functions.
app.use('/api/v1', (/** @type {any} */ req, /** @type {any} */ res, /** @type {() => void} */ next) => {
  const { moduleKey, access } = sessionModuleAccessRequirement(req.path, req.method);
  if (sendModuleGateRefusal(res, moduleAccessVerdict(req.sessionModuleAccess, moduleKey, access))) return;
  next();
});
app.use('/api/v1/recipes', recipesRouter);
app.use('/api/v1/health', healthRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
const base = await new Promise((/** @type {(url: string) => void} */ r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}/api/v1`)));
test.after(() => server.close());
test.beforeEach(() => { actor = ALICE; rights = null; scopes = null; });

/**
 * @param {string} method
 * @param {string} path
 * @param {Record<string, unknown>} [body]
 */
async function call(method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* 204 */ }
  return { status: res.status, body: json };
}

// Spelled out, not derived from the code under test: a column that is named
// differently in one place has to fail here.
const NUTRIENTS = ['energy_kcal', 'fat_g', 'saturated_fat_g', 'carbs_g', 'sugar_g', 'protein_g', 'salt_g', 'fiber_g'];
const COLUMNS = NUTRIENTS.map((key) => `nutrition_${key}`);
/** Eight different values, so two swapped columns cannot pass. */
const VALUES = { energy_kcal: 650, fat_g: 21.5, saturated_fat_g: 7.25, carbs_g: 80, sugar_g: 12, protein_g: 30, salt_g: 1.25, fiber_g: 6 };
const recipeValues = (/** @type {Record<string, number>} */ values) => Object.fromEntries(Object.entries(values).map(([key, value]) => [`nutrition_${key}`, value]));
const pick = (/** @type {any} */ row, /** @type {string[]} */ keys) => Object.fromEntries(keys.map((key) => [key, row[key]]));
const all = (/** @type {string[]} */ keys, /** @type {number|null} */ value) => Object.fromEntries(keys.map((key) => [key, value]));

async function createRecipe(extra = {}) {
  const res = await call('POST', '/recipes', { title: 'Curry', servings: 4, ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}
const readRecipe = async (/** @type {number} */ id) => (await call('GET', '/recipes')).body.data.find((/** @type {any} */ r) => r.id === id);
const log = (/** @type {Record<string, unknown>} */ body) => call('POST', '/health/nutrition/entries/from-recipe', { consumed_at: '2026-12-01T18:30', ...body });
const entryCount = () => db.prepare('SELECT COUNT(*) AS n FROM health_nutrition_entries').get().n;

test('recipes carries servings and the eight per-portion columns', () => {
  const columns = db.prepare('PRAGMA table_info(recipes)').all().map((/** @type {any} */ c) => c.name);
  for (const name of ['servings', ...COLUMNS]) assert.ok(columns.includes(name), `recipes.${name} is missing`);
});

test('all eight round-trip by name through POST, GET and PUT', async () => {
  const created = await createRecipe(recipeValues(VALUES));
  assert.deepEqual(pick(created, COLUMNS), recipeValues(VALUES));
  assert.deepEqual(pick(await readRecipe(created.id), COLUMNS), recipeValues(VALUES));

  const changed = recipeValues(Object.fromEntries(NUTRIENTS.map((key, i) => [key, 100 + i])));
  const put = await call('PUT', `/recipes/${created.id}`, { title: 'Curry', ...changed });
  assert.equal(put.status, 200);
  assert.deepEqual(pick(put.body.data, COLUMNS), changed);
  assert.deepEqual(pick(await readRecipe(created.id), COLUMNS), changed);
});

test('the other fields of a new recipe land in their own columns, with and without the values', async () => {
  const fields = { title: 'Dal', notes: 'mild', recipe_url: 'https://example.org/dal', preparation: 'Cook.', meal_types: ['lunch'], servings: 3 };
  for (const values of [recipeValues(VALUES), {}]) {
    const { id } = await createRecipe({ ...fields, ...values });
    const stored = await readRecipe(id);
    assert.deepEqual(pick(stored, Object.keys(fields)), fields);
    assert.equal(stored.created_by, ALICE);
    assert.deepEqual(pick(stored, COLUMNS), { ...all(COLUMNS, null), ...values });
  }
});

test('a PUT that does not name the values keeps them', async () => {
  const created = await createRecipe(recipeValues(VALUES));
  const put = await call('PUT', `/recipes/${created.id}`, { title: 'Renamed' });
  assert.deepEqual(pick(put.body.data, COLUMNS), recipeValues(VALUES));
});

test('not stated stays null and a stated zero stays 0, in both directions', async () => {
  const empty = await createRecipe();
  assert.deepEqual(pick(empty, COLUMNS), all(COLUMNS, null));
  const again = await call('PUT', `/recipes/${empty.id}`, { title: 'Curry', ...all(COLUMNS, null) });
  assert.deepEqual(pick(again.body.data, COLUMNS), all(COLUMNS, null));

  const zero = await createRecipe(all(COLUMNS, 0));
  assert.deepEqual(pick(zero, COLUMNS), all(COLUMNS, 0));
  assert.deepEqual(pick(await readRecipe(zero.id), COLUMNS), all(COLUMNS, 0));

  // And from one to the other.
  const toZero = await call('PUT', `/recipes/${empty.id}`, { title: 'Curry', nutrition_sugar_g: 0 });
  assert.equal(toZero.body.data.nutrition_sugar_g, 0);
  const toNull = await call('PUT', `/recipes/${zero.id}`, { title: 'Curry', nutrition_sugar_g: null });
  assert.equal(toNull.body.data.nutrition_sugar_g, null);
  assert.equal(toNull.body.data.nutrition_fat_g, 0);
});

test('a value that is negative, text or absurd is refused', async () => {
  for (const bad of [-1, '5', 100001]) {
    const res = await call('POST', '/recipes', { title: 'Bad', nutrition_fat_g: bad });
    assert.equal(res.status, 400, `${JSON.stringify(bad)} was accepted`);
  }
});

test('a mirrored recipe refuses the nutrition edit with 403 on the server', async () => {
  const account = db.prepare(`
    INSERT INTO recipe_provider_accounts (provider, name, base_url, api_token, created_by)
    VALUES ('mealie', 'Mealie', 'https://mealie.example', 't', ?)
  `).run(ALICE).lastInsertRowid;
  const id = Number(db.prepare(`
    INSERT INTO recipes (title, created_by, provider_account_id, provider_recipe_id) VALUES ('Mirror', ?, ?, 'x1')
  `).run(ALICE, account).lastInsertRowid);
  const res = await call('PUT', `/recipes/${id}`, { title: 'Mirror', ...recipeValues(VALUES) });
  assert.equal(res.status, 403);
  assert.equal(res.body.reason, 'recipe_mirrored');
  assert.deepEqual(pick(await readRecipe(id), COLUMNS), all(COLUMNS, null));
});

test('1.5 portions of a 4-portion recipe log 1.5 times the per-portion values', async () => {
  const recipe = await createRecipe(recipeValues(VALUES));
  const res = await log({ recipe_id: recipe.id, portions: 1.5, meal_type: 'dinner' });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.deepEqual(pick(res.body.data, NUTRIENTS), {
    energy_kcal: 975, fat_g: 32.25, saturated_fat_g: 10.875, carbs_g: 120, sugar_g: 18, protein_g: 45, salt_g: 1.875, fiber_g: 9,
  });
  assert.equal(res.body.data.title, 'Curry');
  assert.equal(res.body.data.meal_type, 'dinner');
  assert.equal(res.body.data.consumed_at, '2026-12-01T18:30');
  assert.equal(res.body.data.user_id, ALICE);
});

test('logging keeps null as null and 0 as 0', async () => {
  const recipe = await createRecipe({ nutrition_sugar_g: 0, nutrition_energy_kcal: 200 });
  const { body } = await log({ recipe_id: recipe.id, portions: 2 });
  assert.equal(body.data.sugar_g, 0);
  assert.equal(body.data.energy_kcal, 400);
  assert.equal(body.data.fat_g, null);
});

test('the logged row does not change when the recipe does', async () => {
  const recipe = await createRecipe(recipeValues(VALUES));
  const logged = (await log({ recipe_id: recipe.id, portions: 1 })).body.data;
  await call('PUT', `/recipes/${recipe.id}`, { title: 'Other', ...all(COLUMNS, 1) });
  const read = async () => (await call('GET', '/health/nutrition/entries')).body.data.find((/** @type {any} */ e) => e.id === logged.id);
  assert.deepEqual(pick(await read(), ['title', ...NUTRIENTS]), { title: 'Curry', ...VALUES });
  await call('DELETE', `/recipes/${recipe.id}`);
  assert.deepEqual(pick(await read(), ['title', ...NUTRIENTS]), { title: 'Curry', ...VALUES });
});

test('a recipe without a number of portions is refused, and nothing is written', async () => {
  const recipe = await createRecipe({ servings: null, nutrition_energy_kcal: 300 });
  const before = entryCount();
  const res = await log({ recipe_id: recipe.id, portions: 1 });
  assert.equal(res.status, 400);
  assert.equal(res.body.reason, 'health_nutrition_recipe_no_servings');
  assert.equal(entryCount(), before);
});

test('portions must be a positive number, and the recipe must exist', async () => {
  const recipe = await createRecipe(recipeValues(VALUES));
  for (const portions of [0, -1, '2', 100, null]) {
    assert.equal((await log({ recipe_id: recipe.id, portions })).status, 400, `${JSON.stringify(portions)} was accepted`);
  }
  assert.equal((await log({ recipe_id: recipe.id })).status, 400);
  const gone = await log({ recipe_id: 999999, portions: 1 });
  assert.equal(gone.status, 404);
  assert.equal(gone.body.reason, 'recipes_recipe_not_found');
});

test('a product beyond the intake limit is refused', async () => {
  const recipe = await createRecipe({ nutrition_energy_kcal: 100000 });
  const before = entryCount();
  assert.equal((await log({ recipe_id: recipe.id, portions: 2 })).status, 400);
  assert.equal(entryCount(), before);
});

test('for another person: only a caregiver, and the row takes the owner default', async () => {
  const recipe = await createRecipe(recipeValues(VALUES));
  const before = entryCount();
  const stranger = await log({ recipe_id: recipe.id, portions: 1, user_id: BOB });
  assert.equal(stranger.status, 403);
  assert.equal(entryCount(), before);

  actor = CARER;
  const carer = await log({ recipe_id: recipe.id, portions: 1, user_id: BOB });
  assert.equal(carer.status, 201);
  assert.equal(carer.body.data.user_id, BOB);
  assert.equal(carer.body.data.created_by, CARER);
  assert.equal(carer.body.data.visibility, 'private');
});

test('without the health module, or with it read-only, nothing can be logged', async () => {
  const recipe = await createRecipe(recipeValues(VALUES));
  const before = entryCount();
  for (const health of ['none', 'read']) {
    rights = { health };
    assert.equal((await log({ recipe_id: recipe.id, portions: 1 })).status, 403, `health: ${health}`);
  }
  assert.equal(entryCount(), before);
});

test('reading the recipe needs the meals module, writing the log needs no meals write', async () => {
  const recipe = await createRecipe(recipeValues(VALUES));
  rights = { meals: 'read' };
  assert.equal((await log({ recipe_id: recipe.id, portions: 1 })).status, 201);
  rights = { meals: 'none' };
  // Before the schema: without the right the answer is 403 for every body, never a 400 naming fields.
  for (const body of [{ recipe_id: recipe.id, portions: 1 }, { portions: 'many' }, { recipe_id: 999999, portions: 1 }]) {
    const res = await log(body);
    assert.equal(res.status, 403, JSON.stringify(body));
    assert.equal(res.body.reason, 'cross_module_access');
  }
});

test('an API token needs the recipes scope beside the health one', async () => {
  const recipe = await createRecipe(recipeValues(VALUES));
  scopes = ['health:write'];
  const refused = await log({ recipe_id: recipe.id, portions: 1 });
  assert.deepEqual([refused.status, refused.body.reason], [403, 'cross_module_access']);
  scopes = ['health:write', 'meals:read'];
  assert.equal((await log({ recipe_id: recipe.id, portions: 1 })).status, 201);
});

test('another member sees neither the log nor a trace of it on the recipe', async () => {
  const recipe = await createRecipe(recipeValues(VALUES));
  const before = await readRecipe(recipe.id);
  const logged = (await log({ recipe_id: recipe.id, portions: 1 })).body.data;
  assert.equal(logged.visibility, 'private');
  actor = BOB;
  for (const path of ['/health/nutrition/entries', `/health/nutrition/entries?user_id=${ALICE}`]) {
    const res = await call('GET', path);
    assert.equal(res.status, 200);
    assert.ok(!res.body.data.some((/** @type {any} */ e) => e.id === logged.id), path);
  }
  assert.deepEqual(await readRecipe(recipe.id), before);
});
