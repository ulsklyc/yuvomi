/**
 * Test: importing a meal plan from Mealie (#1411)
 * Purpose: POST /api/v1/meals/import-plan through the real router with a fake
 *          adapter: the recipe mirror is refreshed before the plan is read,
 *          mirrored recipes are linked, only slots that were empty are filled,
 *          and a provider that refuses leaves the plan as it was.
 * Run: node --test test/test-meals-import-plan.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createContactsMealsApp } from './contacts-meals-app.js';

const dbmod = await import('../server/db.js');
const { _setAdapterFactory } = await import('../server/services/recipe-providers/index.js');
const { REFRESH_WAIT_MS } = await import('../server/services/meal-plan-import.ts');
const db = dbmod.get();

const USER = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('u','U','x','member')").run().lastInsertRowid;
const app = await createContactsMealsApp({
  mount: ['meals'],
  auth: (req, _res, next) => {
    req.authUserId = USER;
    req.authRole = 'member';
    req.session = { userId: USER, role: 'member' };
    next();
  },
});
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}`)));
test.after(() => { server.close(); _setAdapterFactory(null); });

const WEEK = { from: '2026-12-28', to: '2027-01-03' };
/** @param {unknown} [body] */
async function importPlan(body = WEEK) {
  const res = await fetch(`${baseUrl}/api/v1/meals/import-plan`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

/** @type {string[]} */
let steps = [];
const entry = (over = {}) => ({ date: '2026-12-28', entryType: 'dinner', title: '', text: '', recipeId: null, recipeName: '', wholeWeek: false, ...over });
const ramen = { id: 'r-1', ref: 'miso-ramen', slug: 'miso-ramen', updatedAt: '1', title: 'Miso ramen', notes: 'Slurp', hasImage: false, servings: 2,
  ingredients: [{ name: 'Noodles', quantity: '200 g', category: 'Sonstiges' }, { name: 'Miso', quantity: null, category: 'Sonstiges' }] };

/** @param {{ plan?: any[], planError?: Error, listError?: Error, onList?: () => unknown, recipes?: any[], provider?: string, enabled?: number }} [options] */
function connect({ plan = [], planError, listError, onList, recipes = [ramen], provider = 'mealie', enabled = 1 } = {}) {
  steps = [];
  for (const table of ['meals', 'recipes', 'recipe_provider_accounts', 'meal_recurrence_templates']) db.prepare(`DELETE FROM ${table}`).run();
  db.prepare("INSERT INTO recipe_provider_accounts (provider, name, base_url, api_token, enabled, created_by) VALUES (?, 'M', 'http://m.example', 't', ?, ?)").run(provider, enabled, USER);
  _setAdapterFactory(() => ({
    provider,
    testConnection: async () => ({ ok: true, status: 200, linkContext: { groupSlug: 'home' } }),
    listRecipeSummaries: async () => {
      steps.push('recipes');
      await onList?.();
      if (listError) throw listError;
      return recipes.map((r) => ({ id: r.id, ref: r.ref, updatedAt: r.updatedAt }));
    },
    getRecipe: async (/** @type {string} */ ref) => recipes.find((r) => r.ref === ref),
    recipeUrl: () => 'https://mealie.example.com/g/home/r/miso-ramen',
    listMealPlan: async (/** @type {string} */ from, /** @type {string} */ to) => {
      steps.push(`plan ${from} ${to}`);
      if (planError) throw planError;
      return plan;
    },
  }));
}
const stored = () => db.prepare('SELECT date, meal_type, title, recipe_id FROM meals ORDER BY date, id').all().map((/** @type {any} */ r) => ({ ...r }));
const withStatus = (/** @type {number} */ status) => Object.assign(new Error('refused'), { status });

test('a recipe new in Mealie arrives linked, with its ingredients: the mirror is refreshed first', async () => {
  connect({ plan: [entry({ recipeId: 'r-1', recipeName: 'Miso ramen' })] });
  const r = await importPlan();
  assert.equal(r.status, 201);
  assert.deepEqual(steps, ['recipes', 'plan 2026-12-28 2027-01-03']);
  const [meal] = r.body.data;
  assert.equal(meal.title, 'Miso ramen');
  assert.equal(meal.recipe_id, db.prepare("SELECT id FROM recipes WHERE provider_recipe_id = 'r-1'").get().id);
  assert.equal(meal.created_by, USER);
  assert.deepEqual(meal.ingredients.map((/** @type {any} */ i) => [i.name, i.quantity]), [['Noodles', '200 g'], ['Miso', null]]);
  assert.deepEqual([r.body.skipped, r.body.unlinked, r.body.refreshed], [{ occupied: 0, unsupported: 0, hidden: 0, weekly: 0, empty: 0 }, 0, true]);
});

test('entries without a recipe take their title, else the first line of the text; nothing at all is skipped', async () => {
  connect({ plan: [
    entry({ title: 'Eating out' }),
    entry({ date: '2026-12-29', text: 'Leftovers\nfrom Monday' }),
    entry({ date: '2026-12-30', title: '  ' }),
  ] });
  const r = await importPlan();
  assert.deepEqual(stored().map((/** @type {any} */ m) => [m.date, m.title, m.recipe_id]), [['2026-12-28', 'Eating out', null], ['2026-12-29', 'Leftovers', null]]);
  assert.equal(r.body.skipped.empty, 1);
  assert.equal(r.body.unlinked, 0, 'an entry that never had a recipe is not a missing link');
});

test('a slot with a meal stays, and a second import adds nothing', async () => {
  connect({ plan: [entry({ title: 'From Mealie' }), entry({ date: '2026-12-29', title: 'Soup' })] });
  db.prepare("INSERT INTO meals (date, meal_type, title, created_by) VALUES ('2026-12-28', 'dinner', 'Ours', ?)").run(USER);
  const first = await importPlan();
  assert.deepEqual([first.body.data.length, first.body.skipped.occupied], [1, 1]);
  const second = await importPlan();
  assert.equal(second.status, 201);
  assert.deepEqual([second.body.data.length, second.body.skipped.occupied], [0, 2]);
  assert.deepEqual(stored().map((/** @type {any} */ m) => m.title), ['Ours', 'Soup']);
});

test('two imports at once do not double the week', async () => {
  connect({ plan: [entry({ title: 'Soup' })] });
  await Promise.all([importPlan(), importPlan()]);
  assert.equal(stored().length, 1);
});

test('two Mealie entries for one empty slot both arrive', async () => {
  connect({ plan: [entry({ title: 'Soup' }), entry({ title: 'Bread' })] });
  await importPlan();
  assert.deepEqual(stored().map((/** @type {any} */ m) => m.title), ['Soup', 'Bread']);
});

test('types Yuvomi does not have, and days outside the range, are not guessed', async () => {
  connect({ plan: [entry({ entryType: 'side', title: 'Rice' }), entry({ entryType: 'dessert', title: 'Cake' }), entry({ date: '2027-02-01', title: 'Later' }), entry({ entryType: 'lunch', title: 'Wrap' })] });
  const r = await importPlan();
  assert.equal(r.body.skipped.unsupported, 2);
  assert.deepEqual(stored().map((/** @type {any} */ m) => [m.meal_type, m.title]), [['lunch', 'Wrap']]);
});

test('a failed refresh does not stop the import; the missing link is counted', async () => {
  connect({ listError: withStatus(500), plan: [entry({ recipeId: 'r-1', recipeName: 'Miso ramen' })] });
  const r = await importPlan();
  assert.equal(r.status, 201);
  assert.deepEqual([r.body.refreshed, r.body.unlinked], [false, 1]);
  assert.deepEqual(stored().map((/** @type {any} */ m) => [m.title, m.recipe_id]), [['Miso ramen', null]]);
});

test('a plan Mealie refuses is 502 with the case, and nothing is written', async () => {
  connect({ planError: withStatus(403) });
  const r = await importPlan();
  assert.deepEqual([r.status, r.body.reason], [502, 'recipe_providers_sync_auth_failed']);
  assert.deepEqual(stored(), []);
});

test('without an enabled Mealie connection: 409', async () => {
  for (const options of [{ enabled: 0 }, { provider: 'tandoor' }]) {
    connect(options);
    const r = await importPlan();
    assert.deepEqual([r.status, r.body.reason], [409, 'meals_import_no_connection']);
    assert.deepEqual(steps, []);
  }
});

test('a range that is reversed, too long or no date: 400, Mealie is not asked', async () => {
  connect();
  for (const body of [{ from: '2027-01-03', to: '2026-12-28' }, { from: '2026-01-01', to: '2026-12-31' }, { from: '2026-02-31', to: '2026-03-02' }, { from: '2026-12-28' }]) {
    assert.equal((await importPlan(body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(steps, []);
});

test('a title longer than Yuvomi keeps is cut, not refused', async () => {
  connect({ plan: [entry({ title: 'x'.repeat(5000) })] });
  assert.equal((await importPlan()).status, 201);
  assert.ok(stored()[0].title.length < 5000);
});

test('a meal type the household has switched off is counted, not written where nobody sees it', async () => {
  connect({ plan: [entry({ entryType: 'breakfast', title: 'Porridge' }), entry({ title: 'Soup' })] });
  db.prepare("INSERT INTO sync_config (key, value) VALUES ('visible_meal_types', 'lunch,dinner')").run();
  try {
    const { body } = await importPlan();
    assert.deepEqual(stored().map((/** @type {any} */ m) => m.title), ['Soup']);
    assert.equal(body.skipped.hidden, 1);
  } finally {
    db.prepare("DELETE FROM sync_config WHERE key = 'visible_meal_types'").run();
  }
});

test('an entry planned for a whole week has no day: it is counted, not put on the first one', async () => {
  connect({ plan: [entry({ title: 'Some day', wholeWeek: true }), entry({ date: '2026-12-27', title: 'Overlaps', wholeWeek: true })] });
  const { body } = await importPlan();
  assert.deepEqual(stored(), []);
  assert.equal(body.skipped.weekly, 2);
});

test('a connection removed while the recipes are refreshed is not used any more: 409, nothing written', async () => {
  connect({ plan: [entry({ title: 'Soup' })], onList: () => db.prepare('DELETE FROM recipe_provider_accounts').run() });
  const { status, body } = await importPlan();
  assert.deepEqual([status, body.reason], [409, 'meals_import_no_connection']);
  assert.deepEqual(steps, ['recipes']);
  assert.deepEqual(stored(), []);
});

test('a refresh that takes too long is not waited for: the import goes on and says so', async (t) => {
  /** @type {() => void} */
  let finish = () => {};
  /** @type {() => void} */
  let begun = () => {};
  const listing = new Promise((r) => { begun = () => r(undefined); });
  connect({ plan: [entry({ title: 'Soup' })], onList: () => { begun(); return new Promise((r) => { finish = () => r(undefined); }); } });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const running = importPlan();
  await listing;
  t.mock.timers.tick(REFRESH_WAIT_MS);
  t.mock.timers.reset();
  try {
    const { status, body } = await running;
    assert.deepEqual([status, body.refreshed, body.data.length], [201, false, 1]);
  } finally {
    finish();
  }
});
