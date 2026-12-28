/**
 * Test: Recipe-Provider-Sync-Service (Upsert, Änderungserkennung, Leer-Guard-Löschung)
 * Zweck: sync() gegen einen injizierten Fake-Adapter (kein echtes Netzwerk).
 *        Deckt den sicherheitskritischen Fall ab: ein fehlgeschlagener oder
 *        leerer Abruf darf den lokalen Mirror nie leeren (vgl. calendar-prune.js).
 *        Deckt außerdem ab, dass der Upsert-Schlüssel der Providers stabile Id
 *        ist, nicht der (bei Umbenennung wechselnde) ref/Slug. Der Fake-Adapter-
 *        Hook (_setAdapterFactory) lebt auf recipe-providers/index.js, nicht mehr
 *        als lokaler Export des Sync-Moduls.
 * Ausführen: node --test test/test-recipe-provider-sync.js
 */

process.env.DB_PATH = ':memory:';

import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const db = await import('../server/db.js');
const sync = await import('../server/services/recipe-provider-sync.js');
const { _setAdapterFactory } = await import('../server/services/recipe-providers/index.js');
const { assignPantryProduct } = await import('../server/services/pantry-products.js');
const { handOverToShoppingList } = await import('../server/services/kitchen-handover.js');
const conn = db.get();

const OWNER = conn.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES ('owner','Owner','x','member')`).run().lastInsertRowid;

function newAccount(name = 'Zuhause', provider = 'mealie') {
  return conn.prepare(`
    INSERT INTO recipe_provider_accounts (name, base_url, api_token, provider, created_by) VALUES (?, ?, 'tok', ?, ?)
  `).run(name, `https://${name.toLowerCase()}.example.com`, provider, OWNER).lastInsertRowid;
}

function mirroredRecipes(accountId) {
  return conn.prepare('SELECT title, provider_recipe_id FROM recipes WHERE provider_account_id = ? ORDER BY id ASC').all(accountId);
}

function ingredientsFor(accountId, providerRecipeId) {
  const recipe = conn.prepare('SELECT id FROM recipes WHERE provider_account_id = ? AND provider_recipe_id = ?').get(accountId, providerRecipeId);
  return conn.prepare('SELECT name, quantity, category FROM recipe_ingredients WHERE recipe_id = ? ORDER BY id ASC').all(recipe.id);
}

// sync() iteriert über ALLE aktivierten Accounts, nicht nur den des aktuellen
// Tests - ohne diesen Reset würden spätere Tests die Mirror-Rezepte früherer
// Tests mitsynchronisieren (falsche imported/deleted-Zählungen).
beforeEach(() => { conn.prepare('UPDATE recipe_provider_accounts SET enabled = 0').run(); });
afterEach(() => _setAdapterFactory(null));

// summaries: [{ id, ref, updatedAt }]; details: { [ref]: { id, updatedAt, slug, title,
// notes, hasImage, ingredients } } - details sind bereits die normalisierte Form,
// die ein echter Adapter aus getRecipe() liefert (Zutaten schon geflacht).
// id ist der stabile Provider-Schlüssel (Upsert-Key), ref wird für getRecipe() gebraucht.
function fakeAdapter(summaries, details, { groupSlug = 'home', fail = false } = {}) {
  return () => ({
    testConnection: async () => {
      if (fail) throw new Error('network down');
      return { ok: true, status: 200, linkContext: { groupSlug } };
    },
    listRecipeSummaries: async () => {
      if (fail) throw new Error('network down');
      return summaries;
    },
    getRecipe: async (ref) => details[ref],
    recipeUrl: (linkContext, { slug }) => `https://mealie.example.com/g/${linkContext?.groupSlug}/r/${slug}`,
  });
}

test('sync(): keine aktivierten Accounts → No-Op', async () => {
  const result = await sync.sync();
  assert.deepEqual(result, { success: true, syncedAccounts: 0, imported: 0, updated: 0, deleted: 0 });
});

test('sync(): importiert neue Rezepte inkl. Zutaten, setzt recipe_url, last_sync', async () => {
  const accountId = newAccount('Import');
  _setAdapterFactory(fakeAdapter(
    [{ id: 'uuid-pancakes', ref: 'pancakes', updatedAt: '2026-01-01T00:00:00Z' }],
    { pancakes: {
      id: 'uuid-pancakes', updatedAt: '2026-01-01T00:00:00Z', slug: 'pancakes', title: 'Pancakes', notes: 'Fluffy', hasImage: false,
      ingredients: [{ name: 'flour', quantity: '2 cups', category: 'Backwaren' }],
    } },
  ));

  const result = await sync.sync();
  assert.equal(result.imported, 1);

  const [recipe] = mirroredRecipes(accountId);
  assert.equal(recipe.title, 'Pancakes');
  assert.equal(recipe.provider_recipe_id, 'uuid-pancakes');
  const row = conn.prepare('SELECT recipe_url, notes FROM recipes WHERE provider_account_id = ?').get(accountId);
  assert.equal(row.recipe_url, 'https://mealie.example.com/g/home/r/pancakes');
  assert.equal(row.notes, 'Fluffy');
  assert.deepEqual(ingredientsFor(accountId, 'uuid-pancakes'), [{ name: 'flour', quantity: '2 cups', category: 'Backwaren' }]);

  const account = conn.prepare('SELECT last_sync, last_error FROM recipe_provider_accounts WHERE id = ?').get(accountId);
  assert.ok(account.last_sync);
  assert.equal(account.last_error, null);
});

test('sync(): unveränderte updatedAt → überspringt Neuimport der Zutaten', async () => {
  newAccount('Unverändert');
  const summaries = [{ id: 'uuid-soup', ref: 'soup', updatedAt: '2026-01-01T00:00:00Z' }];
  const details = { soup: {
    id: 'uuid-soup', updatedAt: '2026-01-01T00:00:00Z', slug: 'soup', title: 'Soup', notes: null, hasImage: false,
    ingredients: [{ name: 'broth', quantity: '1 liter', category: 'Sonstiges' }],
  } };
  _setAdapterFactory(fakeAdapter(summaries, details));
  await sync.sync();

  // Zweiter Lauf: gleiche updatedAt, getRecipe würde bei Aufruf einen Fehler
  // werfen - wird er trotzdem aufgerufen, schlägt der Test fehl.
  _setAdapterFactory(() => ({
    testConnection: async () => ({ ok: true, status: 200, linkContext: { groupSlug: 'home' } }),
    listRecipeSummaries: async () => summaries,
    getRecipe: async () => { throw new Error('sollte nicht aufgerufen werden'); },
    recipeUrl: (linkContext, { slug }) => `https://mealie.example.com/g/${linkContext?.groupSlug}/r/${slug}`,
  }));
  const result = await sync.sync();
  assert.equal(result.imported, 0);
  assert.equal(result.updated, 0);
});

// #2363: ein Adapter, der mehr Felder spiegelt als frueher (Mealie: Schritte in
// notes), muss schon gespiegelte Rezepte EINMAL neu holen, obwohl sich ihr
// updatedAt beim Provider nicht geaendert hat - sonst bekommen genau die
// Bestandsrezepte des Melders ihre Schritte nie. Ohne Migration: der Adapter
// nennt sein mirrorFormat, der Sync haengt es an den gespeicherten Stand.
test('sync(): neues mirrorFormat des Adapters → Bestandsrezept wird einmal neu geholt, danach wieder uebersprungen (#2363)', async () => {
  const accountId = newAccount('FormatWechsel');
  const summaries = [{ id: 'uuid-stew', ref: 'stew', updatedAt: '2026-01-01T00:00:00Z' }];
  const oldDetail = { id: 'uuid-stew', updatedAt: '2026-01-01T00:00:00Z', slug: 'stew', title: 'Stew', notes: 'Deftig', hasImage: false, ingredients: [] };
  // Erster Lauf wie vor dem Fix: Adapter ohne mirrorFormat.
  _setAdapterFactory(fakeAdapter(summaries, { stew: oldDetail }));
  await sync.sync();

  let calls = 0;
  const withFormat = () => ({
    ...fakeAdapter(summaries, {})(),
    mirrorFormat: 2,
    getRecipe: async () => { calls++; return { ...oldDetail, notes: 'Deftig\n\n1. Kochen.' }; },
  });
  _setAdapterFactory(withFormat);
  const first = await sync.sync();
  assert.equal(calls, 1);
  assert.equal(first.updated, 1);
  assert.equal(conn.prepare('SELECT notes FROM recipes WHERE provider_account_id = ?').get(accountId).notes, 'Deftig\n\n1. Kochen.');

  const second = await sync.sync();
  assert.equal(calls, 1, 'zweiter Lauf mit gleichem updatedAt und gleichem Format holt nicht erneut');
  assert.equal(second.updated, 0);
});

test('sync(): preparation des Adapters landet in recipes.preparation, bei Insert und Update (#1751)', async () => {
  const accountId = newAccount('Zubereitung');
  const stored = () => conn.prepare('SELECT preparation FROM recipes WHERE provider_account_id = ?').get(accountId).preparation;
  for (const [updatedAt, preparation] of [['2026-01-01T00:00:00Z', '1. Kochen.'], ['2026-02-01T00:00:00Z', '1. Backen.'], ['2026-03-01T00:00:00Z', null]]) {
    _setAdapterFactory(fakeAdapter([{ id: 'uuid-pie', ref: 'pie', updatedAt }], { pie: {
      id: 'uuid-pie', updatedAt, slug: 'pie', title: 'Pie', notes: null, preparation, hasImage: false, ingredients: [],
    } }));
    await sync.sync();
    assert.equal(stored(), preparation);
  }
});

// #2558 / #2355: die Portionen des Quellrezepts landen in recipes.servings,
// beim Anlegen wie beim Aktualisieren; faellt die Angabe beim Provider weg,
// wird sie auch hier wieder leer.
test('sync(): servings des Adapters landet in recipes.servings, bei Insert und Update (#2558)', async () => {
  const accountId = newAccount('Portionen');
  const servingsNow = () => conn.prepare('SELECT servings FROM recipes WHERE provider_account_id = ?').get(accountId).servings;
  const run = async (updatedAt, servings) => {
    const summaries = [{ id: 'uuid-chili', ref: 'chili', updatedAt }];
    _setAdapterFactory(fakeAdapter(summaries, { chili: {
      id: 'uuid-chili', updatedAt, slug: 'chili', title: 'Chili', notes: null, hasImage: false, servings, ingredients: [],
    } }));
    await sync.sync();
  };
  await run('2026-01-01T00:00:00Z', 5);
  assert.equal(servingsNow(), 5);
  await run('2026-01-02T00:00:00Z', 3);
  assert.equal(servingsNow(), 3);
  await run('2026-01-03T00:00:00Z', null);
  assert.equal(servingsNow(), null);
});

// #1329: die Naehrwerte der Quelle. `null` je Wert heisst "nicht angegeben" und leert
// ihn; fehlt die ganze Angabe, bleibt der letzte bekannte Stand stehen.
test('sync(): nutrition des Adapters landet in den acht Spalten, ohne Angabe bleibt der letzte Stand (#1329)', async () => {
  const accountId = newAccount('Naehrwerte');
  const columns = ['energy_kcal', 'fat_g', 'saturated_fat_g', 'carbs_g', 'sugar_g', 'protein_g', 'salt_g', 'fiber_g'];
  const stored = () => conn.prepare(`SELECT ${columns.map((c) => `nutrition_${c} AS ${c}`).join(', ')} FROM recipes WHERE provider_account_id = ?`).get(accountId);
  let day = 0;
  const run = async (/** @type {object} */ extra) => {
    const updatedAt = `2026-01-0${++day}T00:00:00Z`;
    _setAdapterFactory(fakeAdapter([{ id: 'uuid-lasagna', ref: 'lasagna', updatedAt }], { lasagna: {
      id: 'uuid-lasagna', updatedAt, slug: 'lasagna', title: 'Lasagna', notes: null, hasImage: false, servings: 6, ingredients: [], ...extra,
    } }));
    await sync.sync();
  };
  const full = { energy_kcal: 307, fat_g: 18, saturated_fat_g: 9, carbs_g: 18, sugar_g: 10, protein_g: 20, salt_g: 1.44, fiber_g: 0 };
  await run({ nutrition: full });
  assert.deepEqual(stored(), full, 'beim Anlegen');
  await run({ nutrition: { ...full, energy_kcal: 310, sugar_g: null } });
  assert.deepEqual(stored(), { ...full, energy_kcal: 310, sugar_g: null }, 'beim Aktualisieren, ein geleerter Wert ist leer');
  await run({ nutrition: Object.fromEntries(columns.map((c) => [c, null])) });
  assert.deepEqual(stored(), Object.fromEntries(columns.map((c) => [c, null])), 'bei der Quelle ganz geleert');
  await run({ nutrition: { ...full, energy_kcal: 310, sugar_g: null } });
  await run({ nutrition: null });
  assert.deepEqual(stored(), { ...full, energy_kcal: 310, sugar_g: null }, 'keine Angabe');
  await run({});
  assert.deepEqual(stored(), { ...full, energy_kcal: 310, sugar_g: null }, 'ein Adapter ohne das Feld (Tandoor)');
});

test('sync(): ein vor #1329 gespiegeltes, bei Mealie unveraendertes Rezept bekommt die Naehrwerte im naechsten Lauf, danach kein Abruf mehr', async (t) => {
  const recipe = await labelledMealie(t, [null]);
  await sync.sync();
  const { stamp } = /** @type {{ stamp: string }} */ (conn.prepare("SELECT provider_updated_at AS stamp FROM recipes WHERE provider_recipe_id = 'uuid-l'").get());
  assert.match(stamp, /#f\d+#c/);
  conn.prepare("UPDATE recipes SET provider_updated_at = ? WHERE provider_recipe_id = 'uuid-l'").run(stamp.replace(/#f\d+/, '#f6'));
  recipe.nutrition = { calories: '307', sodiumContent: '577' };
  const row = () => conn.prepare("SELECT nutrition_energy_kcal AS energy, nutrition_salt_g AS salt, nutrition_fat_g AS fat FROM recipes WHERE provider_recipe_id = 'uuid-l'").get();
  assert.deepEqual(row(), { energy: null, salt: null, fat: null });
  await sync.sync();
  assert.deepEqual(row(), { energy: 307, salt: 1.44, fat: null });
  assert.equal(recipe.fetched, 2);
  await sync.sync();
  assert.equal(recipe.fetched, 2, 'unveraendert, also kein Abruf');
});

test('sync(): Gruppen der Zutaten landen an ihrer ersten Zutat; ein aelterer Spiegel holt sie im naechsten Lauf nach (#2822)', async (t) => {
  const recipe = await labelledMealie(t, [null, null, null]);
  await sync.sync();
  const { id, stamp } = /** @type {{ id: number, stamp: string }} */ (conn.prepare("SELECT id, provider_updated_at AS stamp FROM recipes WHERE provider_recipe_id = 'uuid-l' ORDER BY id DESC").get());
  const groups = () => conn.prepare('SELECT name, group_title AS title FROM recipe_ingredients WHERE recipe_id = ? ORDER BY id').all(id).map((/** @type {any} */ r) => [r.name, r.title]);
  assert.deepEqual(groups(), [['item-0', null], ['item-1', null], ['item-2', null]]);
  conn.prepare('UPDATE recipes SET provider_updated_at = ? WHERE id = ?').run(stamp.replace(/#f\d+/, '#f7'), id);
  recipe.titles = ['Dough', null, 'Filling'];
  await sync.sync();
  assert.deepEqual(groups(), [['item-0', 'Dough'], ['item-1', null], ['item-2', 'Filling']]);
  recipe.titles = [];
  recipe.updatedAt = '2026-01-02T00:00:00Z';
  await sync.sync();
  assert.deepEqual(groups(), [['item-0', null], ['item-1', null], ['item-2', null]], 'bei der Quelle entfernt');
  assert.equal(recipe.fetched, 3);
});

test('sync(): unveränderte updatedAt, aber geänderte external_url → recipe_url wird trotzdem neu gebaut, ohne getRecipe erneut aufzurufen', async () => {
  const accountId = newAccount('LinkWechsel');
  const summaries = [{ id: 'uuid-tarte', ref: 'tarte', updatedAt: '2026-01-01T00:00:00Z' }];
  const details = { tarte: {
    id: 'uuid-tarte', updatedAt: '2026-01-01T00:00:00Z', slug: 'tarte', title: 'Tarte', notes: null, hasImage: false, ingredients: [],
  } };
  _setAdapterFactory(fakeAdapter(summaries, details));
  await sync.sync();
  const before = conn.prepare('SELECT recipe_url FROM recipes WHERE provider_account_id = ?').get(accountId);
  assert.equal(before.recipe_url, 'https://mealie.example.com/g/home/r/tarte');

  // Zweiter Lauf simuliert eine nachträglich gesetzte external_url: derselbe
  // Slug, aber ein anderer linkBase. getRecipe darf trotzdem nicht erneut
  // aufgerufen werden - die URL wird nur aus dem gespeicherten Slug neu gebaut.
  _setAdapterFactory(() => ({
    testConnection: async () => ({ ok: true, status: 200, linkContext: { groupSlug: 'home' } }),
    listRecipeSummaries: async () => summaries,
    getRecipe: async () => { throw new Error('sollte nicht aufgerufen werden'); },
    recipeUrl: (linkContext, { slug }) => `https://cook.example.com/g/${linkContext?.groupSlug}/r/${slug}`,
  }));
  await sync.sync();
  const after = conn.prepare('SELECT recipe_url FROM recipes WHERE provider_account_id = ?').get(accountId);
  assert.equal(after.recipe_url, 'https://cook.example.com/g/home/r/tarte');
});

test('sync(): unveränderte updatedAt, aber kein groupSlug diesmal → alter recipe_url bleibt unangetastet statt auf null zu fallen', async () => {
  const accountId = newAccount('KeinGroupSlug');
  const summaries = [{ id: 'uuid-brot', ref: 'brot', updatedAt: '2026-01-01T00:00:00Z' }];
  const details = { brot: {
    id: 'uuid-brot', updatedAt: '2026-01-01T00:00:00Z', slug: 'brot', title: 'Brot', notes: null, hasImage: false, ingredients: [],
  } };
  _setAdapterFactory(fakeAdapter(summaries, details));
  await sync.sync();
  const before = conn.prepare('SELECT recipe_url FROM recipes WHERE provider_account_id = ?').get(accountId);
  assert.equal(before.recipe_url, 'https://mealie.example.com/g/home/r/brot');

  // testConnection() liefert diesmal ok, aber ohne groupSlug (z. B. Mealie-
  // Versionsunterschied) - recipeUrl(linkContext, {slug}) würde null bauen.
  _setAdapterFactory(() => ({
    testConnection: async () => ({ ok: true, status: 200, linkContext: { groupSlug: null } }),
    listRecipeSummaries: async () => summaries,
    getRecipe: async () => { throw new Error('sollte nicht aufgerufen werden'); },
    recipeUrl: (linkContext, { slug }) => (linkContext?.groupSlug ? `https://mealie.example.com/g/${linkContext.groupSlug}/r/${slug}` : null),
  }));
  await sync.sync();
  const after = conn.prepare('SELECT recipe_url FROM recipes WHERE provider_account_id = ?').get(accountId);
  assert.equal(after.recipe_url, 'https://mealie.example.com/g/home/r/brot');
});

test('sync(): geänderte updatedAt → aktualisiert Titel und ersetzt Zutaten', async () => {
  const accountId = newAccount('Ändert');
  _setAdapterFactory(fakeAdapter(
    [{ id: 'uuid-stew', ref: 'stew', updatedAt: '2026-01-01T00:00:00Z' }],
    { stew: { id: 'uuid-stew', updatedAt: '2026-01-01T00:00:00Z', slug: 'stew', title: 'Stew v1', notes: null, hasImage: false, ingredients: [{ name: 'carrot', quantity: null, category: 'Obst & Gemüse' }] } },
  ));
  await sync.sync();

  _setAdapterFactory(fakeAdapter(
    [{ id: 'uuid-stew', ref: 'stew', updatedAt: '2026-02-01T00:00:00Z' }],
    { stew: { id: 'uuid-stew', updatedAt: '2026-02-01T00:00:00Z', slug: 'stew', title: 'Stew v2', notes: null, hasImage: false, ingredients: [{ name: 'potato', quantity: null, category: 'Obst & Gemüse' }] } },
  ));
  const result = await sync.sync();
  assert.equal(result.updated, 1);

  const row = conn.prepare('SELECT title FROM recipes WHERE provider_account_id = ?').get(accountId);
  assert.equal(row.title, 'Stew v2');
  assert.deepEqual(ingredientsFor(accountId, 'uuid-stew').map((i) => i.name), ['potato']);
});

test('sync(): Rezept-Umbenennung beim Provider (Ref/Slug ändert sich, Id bleibt) → Update, kein Löschen+Neuanlegen', async () => {
  // Regression: der Upsert-Schlüssel muss die stabile Provider-Id sein. Würde
  // stattdessen der Ref/Slug verwendet, sähe eine Umbenennung wie "altes Rezept
  // gelöscht, neues angelegt" aus und jede Essensplan-Verknüpfung ginge verloren
  // (meals.recipe_id ON DELETE SET NULL).
  const accountId = newAccount('Umbenennung');
  _setAdapterFactory(fakeAdapter(
    [{ id: 'uuid-stable', ref: 'alter-name', updatedAt: '2026-01-01T00:00:00Z' }],
    { 'alter-name': { id: 'uuid-stable', updatedAt: '2026-01-01T00:00:00Z', slug: 'alter-name', title: 'Alter Name', notes: null, hasImage: false, ingredients: [] } },
  ));
  await sync.sync();
  const [before] = mirroredRecipes(accountId);
  const recipeId = conn.prepare('SELECT id FROM recipes WHERE provider_account_id = ?').get(accountId).id;

  // Provider liefert jetzt einen neuen Ref/Slug für dieselbe Id (Umbenennung).
  _setAdapterFactory(fakeAdapter(
    [{ id: 'uuid-stable', ref: 'neuer-name', updatedAt: '2026-02-01T00:00:00Z' }],
    { 'neuer-name': { id: 'uuid-stable', updatedAt: '2026-02-01T00:00:00Z', slug: 'neuer-name', title: 'Neuer Name', notes: null, hasImage: false, ingredients: [] } },
  ));
  const result = await sync.sync();

  assert.equal(result.updated, 1);
  assert.equal(result.imported, 0);
  assert.equal(result.deleted, 0);
  const [after] = mirroredRecipes(accountId);
  assert.equal(after.title, 'Neuer Name');
  assert.equal(before.provider_recipe_id, after.provider_recipe_id); // gleiche Id
  // Dieselbe recipes.id - keine Neuanlage, also bleibt jede meals.recipe_id-Referenz intakt.
  assert.equal(conn.prepare('SELECT id FROM recipes WHERE provider_account_id = ?').get(accountId).id, recipeId);
});

test('sync(): Rezept verschwindet beim Provider → wird lokal gelöscht (Leer-Guard greift NICHT, da andere Summaries geliefert werden)', async () => {
  const accountId = newAccount('Prune');
  _setAdapterFactory(fakeAdapter(
    [{ id: 'uuid-a', ref: 'a', updatedAt: 't1' }, { id: 'uuid-b', ref: 'b', updatedAt: 't1' }],
    {
      a: { id: 'uuid-a', updatedAt: 't1', slug: 'a', title: 'A', notes: null, hasImage: false, ingredients: [] },
      b: { id: 'uuid-b', updatedAt: 't1', slug: 'b', title: 'B', notes: null, hasImage: false, ingredients: [] },
    },
  ));
  await sync.sync();
  assert.equal(mirroredRecipes(accountId).length, 2);

  // Nur noch 'b' wird geliefert - 'a' muss verschwinden.
  _setAdapterFactory(fakeAdapter(
    [{ id: 'uuid-b', ref: 'b', updatedAt: 't1' }],
    { b: { id: 'uuid-b', updatedAt: 't1', slug: 'b', title: 'B', notes: null, hasImage: false, ingredients: [] } },
  ));
  const result = await sync.sync();
  assert.equal(result.deleted, 1);
  assert.deepEqual(mirroredRecipes(accountId).map((r) => r.provider_recipe_id), ['uuid-b']);
});

test('sync(): SICHERHEIT - fehlgeschlagener Abruf löscht den lokalen Mirror nicht und setzt last_error', async () => {
  const accountId = newAccount('Ausfallsicher');
  _setAdapterFactory(fakeAdapter(
    [{ id: 'uuid-x', ref: 'x', updatedAt: 't1' }],
    { x: { id: 'uuid-x', updatedAt: 't1', slug: 'x', title: 'X', notes: null, hasImage: false, ingredients: [] } },
  ));
  await sync.sync();
  assert.equal(mirroredRecipes(accountId).length, 1);

  _setAdapterFactory(fakeAdapter([], {}, { fail: true }));
  const result = await sync.sync();
  assert.equal(result.syncedAccounts, 0);
  assert.equal(result.deleted, 0);
  assert.equal(mirroredRecipes(accountId).length, 1); // unverändert, NICHT geleert

  const account = conn.prepare('SELECT last_error FROM recipe_provider_accounts WHERE id = ?').get(accountId);
  // Phase 0, Abschnitt H: der Text des Netzes steht im Log, nicht am Konto.
  assert.equal(account.last_error, 'Fetching the recipes failed.');
});

test('sync(): SICHERHEIT - fehlgeschlagener Abruf löscht den lokalen Mirror nicht und setzt last_error (Tandoor-Account)', async () => {
  const accountId = newAccount('AusfallsicherTandoor', 'tandoor');
  _setAdapterFactory(fakeAdapter(
    [{ id: 'uuid-tx', ref: 'tx', updatedAt: 't1' }],
    { tx: { id: 'uuid-tx', updatedAt: 't1', slug: 'tx', title: 'TX', notes: null, hasImage: false, ingredients: [] } },
  ));
  await sync.sync();
  assert.equal(mirroredRecipes(accountId).length, 1);

  _setAdapterFactory(fakeAdapter([], {}, { fail: true }));
  const result = await sync.sync();
  assert.equal(result.syncedAccounts, 0);
  assert.equal(result.deleted, 0);
  assert.equal(mirroredRecipes(accountId).length, 1); // unverändert, NICHT geleert

  const account = conn.prepare('SELECT last_error FROM recipe_provider_accounts WHERE id = ?').get(accountId);
  // Phase 0, Abschnitt H: der Text des Netzes steht im Log, nicht am Konto.
  assert.equal(account.last_error, 'Fetching the recipes failed.');
});

test('sync(): SICHERHEIT - leere Rezeptliste bei bestehendem Mirror wird als Fehler behandelt, nicht als Leerung', async () => {
  const accountId = newAccount('LeerGuard');
  _setAdapterFactory(fakeAdapter(
    [{ id: 'uuid-y', ref: 'y', updatedAt: 't1' }],
    { y: { id: 'uuid-y', updatedAt: 't1', slug: 'y', title: 'Y', notes: null, hasImage: false, ingredients: [] } },
  ));
  await sync.sync();
  assert.equal(mirroredRecipes(accountId).length, 1);

  // Verbindung klappt (testConnection ok), aber die Liste kommt leer zurück -
  // eher ein stiller Server-/Auth-Fehler als eine tatsächlich geleerte Sammlung.
  _setAdapterFactory(fakeAdapter([], {}));
  const result = await sync.sync();
  assert.equal(result.deleted, 0);
  assert.equal(mirroredRecipes(accountId).length, 1);
});

test('sync(): SICHERHEIT - leere Rezeptliste bei bestehendem Mirror wird als Fehler behandelt, nicht als Leerung (Tandoor-Account)', async () => {
  const accountId = newAccount('LeerGuardTandoor', 'tandoor');
  _setAdapterFactory(fakeAdapter(
    [{ id: 'uuid-ty', ref: 'ty', updatedAt: 't1' }],
    { ty: { id: 'uuid-ty', updatedAt: 't1', slug: 'ty', title: 'TY', notes: null, hasImage: false, ingredients: [] } },
  ));
  await sync.sync();
  assert.equal(mirroredRecipes(accountId).length, 1);

  // Verbindung klappt (testConnection ok), aber die Liste kommt leer zurück -
  // eher ein stiller Server-/Auth-Fehler als eine tatsächlich geleerte Sammlung.
  _setAdapterFactory(fakeAdapter([], {}));
  const result = await sync.sync();
  assert.equal(result.deleted, 0);
  assert.equal(mirroredRecipes(accountId).length, 1);
});

test('sync(): deaktivierter Account wird übersprungen', async () => {
  const accountId = newAccount('Deaktiviert');
  conn.prepare('UPDATE recipe_provider_accounts SET enabled = 0 WHERE id = ?').run(accountId);
  _setAdapterFactory(() => ({
    testConnection: async () => { throw new Error('sollte nicht aufgerufen werden'); },
    listRecipeSummaries: async () => { throw new Error('sollte nicht aufgerufen werden'); },
    getRecipe: async () => { throw new Error('sollte nicht aufgerufen werden'); },
    recipeUrl: () => null,
  }));
  const result = await sync.sync();
  assert.equal(result.syncedAccounts, 0);
});

test('sync(): ein fehlschlagender Account blockiert einen zweiten, gesunden Account nicht', async () => {
  const brokenId = newAccount('Kaputt');
  const healthyId = newAccount('Gesund');

  let callCount = 0;
  _setAdapterFactory((account) => {
    callCount += 1;
    if (account.id === brokenId) {
      return {
        testConnection: async () => { throw new Error('kaputt'); },
        listRecipeSummaries: async () => { throw new Error('kaputt'); },
        getRecipe: async () => { throw new Error('unused'); },
        recipeUrl: () => null,
      };
    }
    return {
      testConnection: async () => ({ ok: true, status: 200, linkContext: { groupSlug: 'home' } }),
      listRecipeSummaries: async () => [{ id: 'uuid-z', ref: 'z', updatedAt: 't1' }],
      getRecipe: async () => ({ id: 'uuid-z', updatedAt: 't1', slug: 'z', title: 'Z', notes: null, hasImage: false, ingredients: [] }),
      recipeUrl: (linkContext, { slug }) => `https://mealie.example.com/g/${linkContext?.groupSlug}/r/${slug}`,
    };
  });

  const result = await sync.sync();
  assert.equal(callCount, 2);
  assert.equal(result.syncedAccounts, 1);
  assert.equal(mirroredRecipes(healthyId).length, 1);
  assert.equal(mirroredRecipes(brokenId).length, 0);

  const broken = conn.prepare('SELECT last_error FROM recipe_provider_accounts WHERE id = ?').get(brokenId);
  assert.equal(broken.last_error, 'Fetching the recipes failed.', 'ein unerwarteter Text bleibt im Log (Phase 0 H)');
});

test('syncOne(): synchronisiert nur den angegebenen Account', async () => {
  const idA = newAccount('Einzeln A');
  const idB = newAccount('Einzeln B');
  _setAdapterFactory((account) => ({
    testConnection: async () => ({ ok: true, status: 200, linkContext: { groupSlug: 'home' } }),
    listRecipeSummaries: async () => [{ id: `uuid-${account.id}`, ref: `r-${account.id}`, updatedAt: 't1' }],
    getRecipe: async (ref) => ({ id: `uuid-${account.id}`, updatedAt: 't1', slug: ref, title: ref, notes: null, hasImage: false, ingredients: [] }),
    recipeUrl: (linkContext, { slug }) => `https://mealie.example.com/g/${linkContext?.groupSlug}/r/${slug}`,
  }));

  await sync.syncOne(idA);
  assert.equal(mirroredRecipes(idA).length, 1);
  assert.equal(mirroredRecipes(idB).length, 0);
});

test('syncOne(): unbekannter Account wirft', async () => {
  await assert.rejects(() => sync.syncOne(999999), /not found/i);
});

// --------------------------------------------------------------------------
// Privates Netz (#1053): die Lookup-Ablehnung landet mit dem Schalter in last_error
// --------------------------------------------------------------------------
// Die Konto-Karte zeigt last_error. Bis #1053 stand dort die nackte Hook-Meldung
// "URL resolves to a private IP address: x" - richtig, aber ohne den Schalter,
// der sie behebt. Ein anderer Fehler bleibt unveraendert.

test('sync(): eine Lookup-Ablehnung schreibt last_error MIT dem Schalter, ein anderer Fehler ohne (#1053)', async () => {
  const accountId = newAccount('LanName');
  _setAdapterFactory(() => ({
    testConnection: async () => ({ ok: true, status: 200, linkContext: { groupSlug: 'home' } }),
    listRecipeSummaries: async () => { throw new Error('URL resolves to a private IP address: 192.168.0.9'); },
    getRecipe: async () => { throw new Error('sollte nicht aufgerufen werden'); },
    recipeUrl: () => null,
  }));
  await sync.sync();
  const refused = conn.prepare('SELECT last_error FROM recipe_provider_accounts WHERE id = ?').get(accountId);
  assert.match(refused.last_error, /private IP address: 192\.168\.0\.9/, 'die Adresse aus der Hook-Meldung bleibt');
  assert.match(refused.last_error, /RECIPE_PROVIDER_ALLOW_PRIVATE_NETWORK=true/, 'und der Schalter steht dabei');

  _setAdapterFactory(() => ({
    testConnection: async () => ({ ok: true, status: 200, linkContext: { groupSlug: 'home' } }),
    listRecipeSummaries: async () => { throw new Error('network down'); },
    getRecipe: async () => null,
    recipeUrl: () => null,
  }));
  await sync.sync();
  const plain = conn.prepare('SELECT last_error FROM recipe_provider_accounts WHERE id = ?').get(accountId);
  assert.equal(plain.last_error, 'Fetching the recipes failed.', 'kein Hinweis, wo er nicht hingehoert, und kein Text des Netzes (Phase 0 H)');
});

// --------------------------------------------------------------------------
// DER FALL DES LETZTEN FEHLSCHLAGS (#1909, Migration 255). Die Konto-Karte
// sagt ihn als Satz der App; `last_error` bleibt der rohe Text fuer Log und
// API. Der Fake wirft dieselben KLASSEN wie die echten Adapter (Status aus
// #request, Netzcode, BlockedAddressError, SyntaxError) - welche das sind,
// messen test:recipe-provider-adapter und -tandoor-adapter am echten Server.
// --------------------------------------------------------------------------

const { BlockedAddressError } = await import('../server/utils/ssrf.js');

function failingAdapter(makeError) {
  return () => ({
    testConnection: async () => ({ ok: false, status: 0, error: 'egal' }),
    listRecipeSummaries: async () => { throw makeError(); },
    getRecipe: async () => { throw new Error('sollte nicht aufgerufen werden'); },
    recipeUrl: () => null,
  });
}
const withStatus = (status) => Object.assign(new Error(`Mealie request failed (${status})`), { status });
const withCode = (code) => Object.assign(new Error(`getaddrinfo ${code} mealie`), { code });
const failureRow = (id) => conn.prepare(
  'SELECT last_error, last_error_reason, last_error_params, last_sync FROM recipe_provider_accounts WHERE id = ?',
).get(id);
const statusOf = (id) => sync.getStatus(conn).find((a) => a.id === id);

test('syncOne(): ein Fehlschlag speichert seinen Fall neben dem Text, getStatus liefert ihn (#1909)', async () => {
  const accountId = newAccount('FallJeKlasse');
  for (const [makeError, reason, params] of [
    [() => withStatus(401), 'recipe_providers_sync_auth_failed', null],
    [() => withStatus(403), 'recipe_providers_sync_auth_failed', null],
    [() => withStatus(404), 'recipe_providers_sync_wrong_url', null],
    [() => withStatus(502), 'recipe_providers_sync_http_status', { status: 502 }],
    [() => withCode('ENOTFOUND'), 'recipe_providers_sync_unreachable', null],
    [() => withCode('ECONNREFUSED'), 'recipe_providers_sync_unreachable', null],
    [() => withCode('DEPTH_ZERO_SELF_SIGNED_CERT'), 'recipe_providers_sync_certificate', null],
    [() => new BlockedAddressError('192.168.0.9'), 'recipe_providers_private_network', null],
    [() => new SyntaxError('Unexpected token < in JSON'), 'recipe_providers_sync_bad_response', null],
  ]) {
    _setAdapterFactory(failingAdapter(makeError));
    const result = await sync.syncOne(accountId);
    const err = makeError();
    assert.equal(result.failed, true);
    assert.equal(result.reason, reason, `${err.message}: Antwort`);
    assert.deepEqual(result.params, params ?? undefined, `${err.message}: Zahlen in der Antwort`);
    const row = failureRow(accountId);
    assert.equal(row.last_error_reason, reason, `${err.message}: gespeichert`);
    assert.equal(row.last_error_params, params ? JSON.stringify(params) : null);
    // Phase 0, Abschnitt H: eigene Saetze (Status des Adapters, unlesbare
    // Antwort, Ablehnung des Lookup-Hooks) bleiben, der Text des Netzes nicht.
    const own = Number.isInteger(err.status) || err.name === 'ProviderResponseError' || /private IP address/.test(err.message);
    if (own) assert.ok(row.last_error.startsWith(err.message), `${err.message}: eigener Satz bleibt`);
    else assert.equal(row.last_error, 'Fetching the recipes failed.', `${err.message}: fester Satz`);
    const status = statusOf(accountId);
    assert.equal(status.lastError, row.last_error);
    assert.equal(status.lastErrorReason, reason);
    assert.deepEqual(status.lastErrorParams, params, 'die Zahlen kommen als Objekt, nicht als JSON-Text');
  }
});

test('syncOne(): ein Fehlschlag ohne bekannten Fall raeumt den alten Fall ab, ein Erfolg leert alle drei (#1909)', async () => {
  const accountId = newAccount('FallWechsel');
  _setAdapterFactory(failingAdapter(() => withStatus(503)));
  await sync.syncOne(accountId);
  assert.equal(failureRow(accountId).last_error_reason, 'recipe_providers_sync_http_status');

  // Ein Wurf, den niemand einordnet: der Text ist neu, der alte Fall darf
  // nicht stehen bleiben - sonst sagte die Karte den Satz von vorhin.
  _setAdapterFactory(failingAdapter(() => new TypeError('body.items is not iterable')));
  await sync.syncOne(accountId);
  let row = failureRow(accountId);
  assert.equal(row.last_error, 'Fetching the recipes failed.', 'ein Fehler im Code bleibt im Log (Phase 0 H)');
  assert.equal(row.last_error_reason, null);
  assert.equal(row.last_error_params, null);
  assert.equal(statusOf(accountId).lastErrorReason, null);
  assert.equal(statusOf(accountId).lastErrorParams, null);

  _setAdapterFactory(failingAdapter(() => withStatus(500)));
  await sync.syncOne(accountId);
  _setAdapterFactory(fakeAdapter([], {}));
  const ok = await sync.syncOne(accountId);
  assert.equal(ok.failed, false);
  row = failureRow(accountId);
  assert.ok(row.last_sync);
  assert.deepEqual([row.last_error, row.last_error_reason, row.last_error_params], [null, null, null]);
  const status = statusOf(accountId);
  assert.deepEqual([status.lastError, status.lastErrorReason, status.lastErrorParams], [null, null, null]);
});

test('getStatus(): unlesbare Zahlen werden null, ein Fall ohne Text zaehlt nicht (#1909)', () => {
  const accountId = newAccount('FallKaputt');
  conn.prepare(`UPDATE recipe_provider_accounts SET last_error = 'x', last_error_reason = 'recipe_providers_sync_http_status',
    last_error_params = '{kaputt' WHERE id = ?`).run(accountId);
  assert.equal(statusOf(accountId).lastErrorParams, null);
  conn.prepare("UPDATE recipe_provider_accounts SET last_error_params = '[502]' WHERE id = ?").run(accountId);
  assert.equal(statusOf(accountId).lastErrorParams, null, 'ein Array ist kein Zahlen-Objekt');
  conn.prepare('UPDATE recipe_provider_accounts SET last_error = NULL WHERE id = ?').run(accountId);
  assert.equal(statusOf(accountId).lastErrorReason, null);
});

// =========================================================================
// Die bestaetigte Zuordnung Zutat -> Produkt (#1314, #1448 Teil 4) am Spiegel-Weg
// =========================================================================

/*
 * DERSELBE VORGANG WIE `PUT /recipes/:id`, NUR OHNE MENSCHEN DAVOR: ein
 * Spiegel-Lauf loescht die Zutaten eines Rezepts und legt sie neu an. Die
 * Zuordnung sagt seit Teil 4 von #1448 "diese Schreibweise meint dieses
 * Produkt" fuer den ganzen Haushalt (pantry_product_matches) und gehoert keinem
 * Rezept: ein Lauf setzt keine, auch nicht bei gleichem Namen, und er loescht
 * keine, auch nicht, wenn der Provider eine Zutat umbenennt. Kommt die alte
 * Schreibweise zurueck, meint sie, was der Haushalt bestaetigt hat.
 *
 * Gemessen wird der LAUF, nicht der Quelltext. Ein Textguard laesst offen, ob
 * ihn ueberhaupt jemand als Programm ausfuehrt.
 */

/**
 * Eine Charge mit ihrem Produkt, wie jeder Schreibweg sie anlegt; gibt das Produkt zurueck.
 * @param {string} name
 */
function pantryProduct(name) {
  const item = Number(conn.prepare(
    "INSERT INTO pantry_items (name, quantity, unit, created_by) VALUES (?, 2, 'pcs', ?)",
  ).run(name, OWNER).lastInsertRowid);
  return assignPantryProduct(conn, item, { userId: OWNER });
}
const matchOf = (/** @type {string} */ key) => conn.prepare('SELECT product_id FROM pantry_product_matches WHERE ingredient_key = ?').get(key)?.product_id ?? null;
const confirmMatch = (/** @type {string} */ key, /** @type {number|null} */ productId) => conn.prepare(`
  INSERT INTO pantry_product_matches (ingredient_key, product_id, confirmed_by) VALUES (?, ?, ?)
  ON CONFLICT(ingredient_key) DO UPDATE SET product_id = excluded.product_id
`).run(key, productId, OWNER);

test('sync(): ein Spiegel-Lauf setzt nie eine Zuordnung, auch bei identischem Namen', async () => {
  pantryProduct('Hartweizengriess');
  const accountId = newAccount('Nie-geraten');
  _setAdapterFactory(fakeAdapter(
    [{ id: 'uuid-nudeln', ref: 'nudeln', updatedAt: '2026-01-01T00:00:00Z' }],
    { nudeln: { id: 'uuid-nudeln', updatedAt: '2026-01-01T00:00:00Z', slug: 'nudeln', title: 'Nudeln', notes: null, hasImage: false, ingredients: [{ name: 'Hartweizengriess', quantity: null, category: 'Sonstiges' }] } },
  ));
  await sync.sync();

  assert.deepEqual(ingredientsFor(accountId, 'uuid-nudeln').map((/** @type {any} */ i) => i.name), ['Hartweizengriess'], 'Vorbedingung: die Zutat ist da');
  assert.equal(matchOf('hartweizengriess'), null,
    'ein gleicher Name ist eine Namensaehnlichkeit, keine Aussage des Haushalts (docs/DECISIONS.md Abschnitt 7)');
});

test('sync(): benennt der Provider eine zugeordnete Zutat um, bleibt die Zuordnung des Haushalts stehen', async () => {
  const glas = pantryProduct('Weizenmehl 405');
  const accountId = newAccount('Umbenannte-Zutat');
  _setAdapterFactory(fakeAdapter(
    [{ id: 'uuid-waffel', ref: 'waffel', updatedAt: '2026-01-01T00:00:00Z' }],
    { waffel: { id: 'uuid-waffel', updatedAt: '2026-01-01T00:00:00Z', slug: 'waffel', title: 'Waffeln', notes: null, hasImage: false, ingredients: [{ name: 'Mehl', quantity: null, category: 'Sonstiges' }] } },
  ));
  await sync.sync();

  // Der Haushalt bestaetigt die Zuordnung - der einzige Weg, auf dem eine
  // entsteht (PUT /recipes/:id/ingredient-match verbietet Mirror-Rezepte
  // nicht, es haengt nur ein Produkt an eine Schreibweise).
  confirmMatch('mehl', glas);

  // Der Provider benennt die Zutat um. Hier tut niemand etwas.
  _setAdapterFactory(fakeAdapter(
    [{ id: 'uuid-waffel', ref: 'waffel', updatedAt: '2026-02-01T00:00:00Z' }],
    { waffel: { id: 'uuid-waffel', updatedAt: '2026-02-01T00:00:00Z', slug: 'waffel', title: 'Waffeln', notes: null, hasImage: false, ingredients: [{ name: 'Dinkelmehl', quantity: null, category: 'Sonstiges' }] } },
  ));
  await sync.sync();
  assert.deepEqual(ingredientsFor(accountId, 'uuid-waffel').map((/** @type {any} */ i) => i.name), ['Dinkelmehl'], 'Vorbedingung: die Zutat ist umbenannt');
  assert.equal(matchOf('mehl'), glas, 'die Aussage gehoert dem Haushalt, nicht diesem Rezept');
  assert.equal(matchOf('dinkelmehl'), null, 'und die neue Schreibweise erbt sie nicht');
});

test('sync(): ein unveraenderter Lauf laesst eine bestaetigte Zuordnung in Ruhe', async () => {
  // Die Gegenrichtung, und ohne sie sagt ein stehen gebliebenes Ergebnis oben
  // wenig: ein Lauf, der gar nichts neu schreibt, saehe genauso aus.
  const glas = pantryProduct('Rohrzucker');
  const accountId = newAccount('Bleibt-stehen');
  const details = { kuchen: { id: 'uuid-kuchen', updatedAt: '2026-01-01T00:00:00Z', slug: 'kuchen', title: 'Kuchen', notes: null, hasImage: false, ingredients: [{ name: 'Zucker', quantity: null, category: 'Sonstiges' }] } };
  _setAdapterFactory(fakeAdapter([{ id: 'uuid-kuchen', ref: 'kuchen', updatedAt: '2026-01-01T00:00:00Z' }], details));
  await sync.sync();
  const before = ingredientsFor(accountId, 'uuid-kuchen');
  confirmMatch('zucker', glas);

  // Neues updatedAt, gleiche Zutat: die Zutaten werden wirklich neu geschrieben.
  _setAdapterFactory(fakeAdapter(
    [{ id: 'uuid-kuchen', ref: 'kuchen', updatedAt: '2026-02-01T00:00:00Z' }],
    { kuchen: { ...details.kuchen, updatedAt: '2026-02-01T00:00:00Z' } },
  ));
  await sync.sync();
  assert.deepEqual(ingredientsFor(accountId, 'uuid-kuchen'), before);
  assert.equal(matchOf('zucker'), glas, 'die Schreibweise ist dieselbe, also gilt die Bestaetigung weiter');
});

test('sync(): ein Rezept, das die Quelle loescht, nimmt die Zuordnung des Haushalts nicht mit', async () => {
  const dose = pantryProduct('Kokosmilch Dose');
  const accountId = newAccount('Geloescht');
  _setAdapterFactory(fakeAdapter(
    [{ id: 'uuid-curry', ref: 'curry', updatedAt: '2026-01-01T00:00:00Z' }, { id: 'uuid-dal', ref: 'dal', updatedAt: '2026-01-01T00:00:00Z' }],
    {
      curry: { id: 'uuid-curry', updatedAt: '2026-01-01T00:00:00Z', slug: 'curry', title: 'Curry', notes: null, hasImage: false, ingredients: [{ name: 'Kokosmilch', quantity: null, category: 'Sonstiges' }] },
      dal: { id: 'uuid-dal', updatedAt: '2026-01-01T00:00:00Z', slug: 'dal', title: 'Dal', notes: null, hasImage: false, ingredients: [{ name: 'Linsen', quantity: null, category: 'Sonstiges' }] },
    },
  ));
  await sync.sync();
  confirmMatch('kokosmilch', dose);

  // Die Quelle fuehrt das Curry nicht mehr: der Spiegel loescht das Rezept.
  _setAdapterFactory(fakeAdapter(
    [{ id: 'uuid-dal', ref: 'dal', updatedAt: '2026-01-01T00:00:00Z' }],
    { dal: { id: 'uuid-dal', updatedAt: '2026-01-01T00:00:00Z', slug: 'dal', title: 'Dal', notes: null, hasImage: false, ingredients: [{ name: 'Linsen', quantity: null, category: 'Sonstiges' }] } },
  ));
  await sync.sync();
  assert.deepEqual(mirroredRecipes(accountId).map((/** @type {any} */ r) => r.title), ['Dal'], 'Vorbedingung: das Curry ist weg');
  assert.equal(matchOf('kokosmilch'), dose, 'die Schreibweise meint fuer den Haushalt weiter dieses Produkt');
});

// --------------------------------------------------------
// Rezepte haushaltsweit abgeschaltet (#1660)
// --------------------------------------------------------
function setDisabledModules(modules) {
  conn.prepare(`
    INSERT INTO sync_config (key, value) VALUES ('disabled_modules', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(JSON.stringify(modules));
}

function countingAdapter(calls) {
  const inner = fakeAdapter(
    [{ id: 'uuid-stew', ref: 'stew', updatedAt: '2026-01-01T00:00:00Z' }],
    { stew: { id: 'uuid-stew', updatedAt: '2026-01-01T00:00:00Z', slug: 'stew', title: 'Stew', notes: null, hasImage: false, ingredients: [] } },
  );
  return (account) => {
    const adapter = inner(account);
    return {
      ...adapter,
      testConnection: async (...args) => { calls.push('testConnection'); return adapter.testConnection(...args); },
      listRecipeSummaries: async (...args) => { calls.push('listRecipeSummaries'); return adapter.listRecipeSummaries(...args); },
    };
  };
}

test('Stundenlauf: Rezepte abgeschaltet → fragt den Anbieter nicht und schreibt nichts, nach dem Einschalten schon', async () => {
  const accountId = newAccount('Abgeschaltet');
  const calls = [];
  _setAdapterFactory(countingAdapter(calls));

  try {
    setDisabledModules(['recipes']);
    const skipped = await sync.scheduledSync();
    assert.deepEqual(calls, [], 'kein Abruf beim Anbieter');
    assert.equal(skipped.imported, 0);
    assert.equal(mirroredRecipes(accountId).length, 0);
    const account = conn.prepare('SELECT last_sync FROM recipe_provider_accounts WHERE id = ?').get(accountId);
    assert.equal(account.last_sync, null, 'ein uebersprungener Lauf gilt nicht als Sync');
  } finally {
    setDisabledModules([]);
  }

  const result = await sync.scheduledSync();
  assert.equal(result.imported, 1);
  assert.equal(mirroredRecipes(accountId).length, 1);
});

// Der Zeitgeber ruft den Stundenlauf und nicht `sync()` direkt: sonst stuende
// die Pruefung in einer Funktion, die niemand faehrt. Gemessen am Zeitgeber
// selbst, mit gestellter Uhr: bei abgeschalteten Rezepten fragt weder der
// erste Lauf nach 10 s noch der Stundenlauf den Anbieter, eingeschaltet schon.
test('startScheduler() faehrt scheduledSync(), nicht sync()', async (t) => {
  const accountId = newAccount('Zeitgeber');
  /** @type {string[]} */
  const calls = [];
  _setAdapterFactory(countingAdapter(calls));
  const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    setDisabledModules(['recipes']);
    sync.startScheduler();
    t.mock.timers.tick(10_000);
    await settle();
    t.mock.timers.tick(60 * 60 * 1000);
    await settle();
    assert.equal(calls.length, 0, `der Zeitgeber fragt den Anbieter bei abgeschalteten Rezepten nicht: ${calls.join(', ')}`);
    assert.equal(mirroredRecipes(accountId).length, 0);

    setDisabledModules([]);
    t.mock.timers.tick(60 * 60 * 1000);
    await settle();
    assert.ok(calls.includes('listRecipeSummaries'), 'eingeschaltet laeuft der Stundenlauf');
    assert.equal(mirroredRecipes(accountId).length, 1);
  } finally {
    setDisabledModules([]);
    t.mock.timers.reset();
  }
});

test('sync() und syncOne(): der Sync von Hand bleibt bei abgeschaltetem Modul offen - die Handlung einer Person', async () => {
  const allId = newAccount('HandAlle');
  const calls = [];
  _setAdapterFactory(countingAdapter(calls));
  try {
    setDisabledModules(['recipes']);
    // POST /recipe-providers/sync ruft sync() (alle Konten).
    const all = await sync.sync();
    assert.equal(all.imported, 1);
    assert.ok(calls.includes('listRecipeSummaries'), 'der Anbieter wurde gefragt');
    assert.equal(mirroredRecipes(allId).length, 1);

    // POST /recipe-providers/accounts/:id/sync ruft syncOne().
    const oneId = newAccount('HandEins');
    const one = await sync.syncOne(oneId);
    assert.equal(one.imported, 1);
  } finally {
    setDisabledModules([]);
  }
});

// --------------------------------------------------------------------------
// Zwei Laeufe fuer dasselbe Konto (#2945)
// --------------------------------------------------------------------------
// syncAccount liest die Rezeptliste, liest die lokalen Zeilen, holt die Details
// ueber das Netz und schreibt dann alles auf einmal. Laeuft ein zweiter Lauf
// fuer dasselbe Konto dazwischen (Stundenlauf und "Jetzt synchronisieren"),
// entscheidet der erste auf einer Liste, die aelter ist als das, was der zweite
// geschrieben hat. Die Abfolge entsteht ohne Wartezeit: der erste Lauf haengt an
// einem Promise, das der Test selbst aufloest.

const { setRestoreRunning, SKIPPED_FOR_RESTORE } = await import('../server/utils/restore-state.js');

/** @returns {{ promise: Promise<any>, resolve: (value?: any) => void, reject: (err: Error) => void }} */
function deferred() {
  /** @type {(value?: any) => void} */
  let resolve = () => {};
  /** @type {(err: Error) => void} */
  let reject = () => {};
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** @param {string} ref */
function recipeDetail(ref) {
  return { id: `uuid-${ref}`, updatedAt: 't1', slug: ref, title: ref, notes: null, hasImage: false, ingredients: [] };
}

// Je Aufruf der Fabrik ein eigener Adapter aus `plans` (der erste fuer den
// ersten Lauf, der zweite fuer den zweiten ...). `calls.n` zaehlt mit: die
// Fabrik laeuft synchron am Anfang von syncAccount, ein zweiter Lauf, der ohne
// Riegel sofort beginnt, ist also gleich nach seinem Aufruf daran zu erkennen.
/**
 * @param {Array<{ list: () => Promise<any>, detail: (ref: string) => Promise<any> }>} plans
 * @param {{ n: number, accounts?: any[] }} calls
 */
function plannedAdapters(plans, calls) {
  return (/** @type {any} */ account) => {
    (calls.accounts ??= []).push(account);
    const plan = plans[calls.n++];
    return {
      testConnection: async () => ({ ok: true, status: 200, linkContext: { groupSlug: 'home' } }),
      listRecipeSummaries: () => plan.list(),
      getRecipe: (/** @type {string} */ ref) => plan.detail(ref),
      recipeUrl: (/** @type {any} */ linkContext, /** @type {{ slug: string }} */ { slug }) => `https://mealie.example.com/g/${linkContext?.groupSlug}/r/${slug}`,
    };
  };
}

test('zwei Laeufe: ein Rezept, das ein paralleler Lauf importiert hat, bleibt stehen (#2945)', async () => {
  const accountId = newAccount('Parallel');
  const listA = deferred();
  const calls = { n: 0 };
  _setAdapterFactory(plannedAdapters([
    // Lauf A (Stundenlauf): seine Liste kennt R noch nicht und kommt spaet an.
    { list: () => listA.promise, detail: async (ref) => recipeDetail(ref) },
    // Lauf B ("Jetzt synchronisieren"): listet spaeter, kennt R und importiert es.
    { list: async () => [{ id: 'uuid-s', ref: 's', updatedAt: 't1' }, { id: 'uuid-r', ref: 'r', updatedAt: 't1' }], detail: async (ref) => recipeDetail(ref) },
  ], calls));

  const runA = sync.sync();
  const runB = sync.syncOne(accountId);
  // Beginnt B sofort (kein Riegel), laeuft er hier ganz durch, bevor A seine
  // Liste bekommt - die Abfolge aus dem Issue.
  if (calls.n === 2) await runB;
  listA.resolve([{ id: 'uuid-s', ref: 's', updatedAt: 't1' }]);
  await runA;
  await runB;

  assert.deepEqual(
    mirroredRecipes(accountId).map((/** @type {any} */ r) => r.provider_recipe_id).sort(),
    ['uuid-r', 'uuid-s'],
    'R ist nicht als "verschwunden" geloescht',
  );
});

test('zwei Laeufe: beide sehen ein Rezept als neu, es entsteht genau eine Zeile und kein Wurf (#2945)', async () => {
  const accountId = newAccount('Doppelt');
  const reachedA = deferred();
  const detailA = deferred();
  const calls = { n: 0 };
  const listR = async () => [{ id: 'uuid-r', ref: 'r', updatedAt: 't1' }];
  _setAdapterFactory(plannedAdapters([
    // Lauf A ("Jetzt synchronisieren"): hat seine lokalen Zeilen gelesen (ohne R)
    // und haengt am Detailabruf von R.
    { list: listR, detail: () => { reachedA.resolve(); return detailA.promise; } },
    // Lauf B (Stundenlauf): holt R sofort und legt es an.
    { list: listR, detail: async (ref) => recipeDetail(ref) },
  ], calls));

  const runA = sync.syncOne(accountId);
  await reachedA.promise;
  const runB = sync.sync();
  if (calls.n === 2) await runB;
  detailA.resolve(recipeDetail('r'));

  const resultA = await runA;
  await runB;
  assert.equal(resultA.failed, false, 'der Lauf meldet keinen Fehlschlag');
  assert.deepEqual(mirroredRecipes(accountId).map((/** @type {any} */ r) => r.provider_recipe_id), ['uuid-r']);
});

// Ein wartender Lauf, vor dessen Beginn ein Restore anfaengt, laeuft nicht und
// schreibt nichts auf das Konto - weder ueber "Jetzt synchronisieren" noch ueber
// den Lauf aller Konten. Sonst raeumte sein Platzhalter-Ergebnis den
// Fehlschlag des vorigen Laufs als Erfolg ab.
test('zwei Laeufe: ein wartender Lauf, den ein Restore ueberholt, schreibt nichts auf das Konto (#2945)', async () => {
  const accountId = newAccount('Restore');
  const listA = deferred();
  const calls = { n: 0 };
  const ok = { list: async () => [{ id: 'uuid-r', ref: 'r', updatedAt: 't1' }], detail: async (/** @type {string} */ ref) => recipeDetail(ref) };
  _setAdapterFactory(plannedAdapters([{ list: () => listA.promise, detail: ok.detail }, ok, ok], calls));

  const runA = sync.syncOne(accountId);
  const runB = sync.syncOne(accountId);
  const runAll = sync.sync();
  try {
    setRestoreRunning(true);
    listA.reject(new Error('network down'));
    await runA;
    const resultB = await runB;
    const resultAll = await runAll;
    assert.equal(resultB, SKIPPED_FOR_RESTORE);
    assert.equal(resultAll.syncedAccounts, 0);
    assert.equal(resultAll.imported, 0);
  } finally {
    setRestoreRunning(false);
  }
  const account = conn.prepare('SELECT last_sync, last_error FROM recipe_provider_accounts WHERE id = ?').get(accountId);
  assert.equal(account.last_error, 'Fetching the recipes failed.', 'der Fehlschlag von A bleibt stehen');
  assert.equal(account.last_sync, null);
  assert.equal(mirroredRecipes(accountId).length, 0);
});

// --------------------------------------------------------------------------
// Das Konto, wie es ist, wenn der Lauf beginnt (#2945, Runde 2)
// --------------------------------------------------------------------------
// Ein Lauf, der am Riegel wartet, liest sein Konto erst, wenn er dran ist: was
// ein Admin in der Wartezeit aendert (URL, Token, abschalten, loeschen), gilt.

const okPlan = {
  list: async () => [{ id: 'uuid-r', ref: 'r', updatedAt: 't1' }],
  detail: async (/** @type {string} */ ref) => recipeDetail(ref),
};

test('Konto in der Wartezeit abgeschaltet: der Lauf aller Konten faehrt es nicht, "Jetzt synchronisieren" schon (#2945)', async () => {
  const accountId = newAccount('Abgeschaltet-Wartend');
  const listA = deferred();
  const calls = { n: 0 };
  _setAdapterFactory(plannedAdapters([{ list: () => listA.promise, detail: okPlan.detail }, okPlan, okPlan], calls));

  const runA = sync.syncOne(accountId);
  const runAll = sync.sync();
  const runOne = sync.syncOne(accountId);
  conn.prepare('UPDATE recipe_provider_accounts SET enabled = 0 WHERE id = ?').run(accountId);
  listA.resolve([]);
  await runA;
  const resultAll = /** @type {any} */ (await runAll);
  const resultOne = /** @type {any} */ (await runOne);

  assert.equal(resultAll.syncedAccounts, 0, 'der Lauf aller Konten zaehlt das abgeschaltete nicht');
  assert.equal(calls.n, 2, 'genau ein weiterer Abruf beim Anbieter: der von Hand');
  assert.equal(resultOne.imported, 1, 'syncOne fragt wie bisher nicht nach enabled');
});

test('Konto in der Wartezeit geloescht: der wartende Lauf schreibt nichts und meldet "nicht gefunden" (#2945)', async () => {
  const accountId = newAccount('Geloescht-Wartend');
  const listA = deferred();
  const calls = { n: 0 };
  _setAdapterFactory(plannedAdapters([{ list: () => listA.promise, detail: okPlan.detail }, okPlan, okPlan], calls));

  const runA = sync.syncOne(accountId);
  const runB = sync.syncOne(accountId);
  const runAll = sync.sync();
  conn.prepare('DELETE FROM recipe_provider_accounts WHERE id = ?').run(accountId);
  listA.reject(new Error('network down'));
  await runA;
  await assert.rejects(runB, (/** @type {any} */ err) => /not found/i.test(err.message) && !String(err.code).startsWith('SQLITE'));
  const resultAll = /** @type {any} */ (await runAll);
  assert.equal(resultAll.syncedAccounts, 0);
  assert.equal(calls.n, 1, 'kein Abruf mehr fuer ein geloeschtes Konto');
  assert.equal(mirroredRecipes(accountId).length, 0);
});

test('URL und Token in der Wartezeit geaendert: der Nachlauf benutzt die neuen Werte (#2945)', async () => {
  const accountId = newAccount('Umgezogen');
  const listA = deferred();
  const calls = /** @type {{ n: number, accounts?: any[] }} */ ({ n: 0 });
  _setAdapterFactory(plannedAdapters([{ list: () => listA.promise, detail: okPlan.detail }, okPlan], calls));

  const runA = sync.syncOne(accountId);
  const runB = sync.syncOne(accountId);
  conn.prepare('UPDATE recipe_provider_accounts SET base_url = ?, api_token = ? WHERE id = ?')
    .run('https://neu.example.com', 'tok-neu', accountId);
  listA.resolve([]);
  await runA;
  await runB;

  assert.equal(calls.n, 2);
  const accounts = /** @type {any[]} */ (calls.accounts);
  assert.equal(accounts[1].base_url, 'https://neu.example.com');
  assert.equal(accounts[1].api_token, 'tok-neu');
});

test('Konto waehrend der Detailabrufe geloescht: der Lauf schreibt nichts, wirft nicht, das naechste Konto laeuft (#2945)', async () => {
  const goneId = newAccount('Weg-Mitten');
  const nextId = newAccount('Danach');
  const reached = deferred();
  const detailGone = deferred();
  const calls = { n: 0 };
  _setAdapterFactory(plannedAdapters([
    { list: okPlan.list, detail: () => { reached.resolve(); return detailGone.promise; } },
    okPlan,
  ], calls));

  const runAll = sync.sync();
  await reached.promise;
  conn.prepare('DELETE FROM recipe_provider_accounts WHERE id = ?').run(goneId);
  detailGone.resolve(recipeDetail('r'));
  const result = /** @type {any} */ (await runAll);

  assert.equal(result.syncedAccounts, 1);
  assert.equal(mirroredRecipes(goneId).length, 0);
  assert.deepEqual(mirroredRecipes(nextId).map((/** @type {any} */ r) => r.provider_recipe_id), ['uuid-r']);
});

test('Konto waehrend der Detailabrufe geloescht: "Jetzt synchronisieren" meldet "nicht gefunden" statt eines Datenbankfehlers (#2945)', async () => {
  const goneId = newAccount('Weg-Mitten-Eins');
  const reached = deferred();
  const detailGone = deferred();
  const calls = { n: 0 };
  _setAdapterFactory(plannedAdapters([{ list: okPlan.list, detail: () => { reached.resolve(); return detailGone.promise; } }], calls));

  const runOne = sync.syncOne(goneId);
  await reached.promise;
  conn.prepare('DELETE FROM recipe_provider_accounts WHERE id = ?').run(goneId);
  detailGone.resolve(recipeDetail('r'));
  await assert.rejects(runOne, (/** @type {any} */ err) => /not found/i.test(err.message) && !String(err.code).startsWith('SQLITE'));
  assert.equal(mirroredRecipes(goneId).length, 0);
});

// --------------------------------------------------------
// #3790: ein Label mit dem Namen einer Einkaufskategorie
// --------------------------------------------------------

/**
 * Mealie mit echtem Adapter gegen einen lokalen Server: ein Rezept, je Label eine
 * Zutat `item-<n>`. `recipe.labels` und `recipe.updatedAt` sind zwischen den
 * Laeufen aenderbar, `fetched` zaehlt die Detailabrufe.
 */
/**
 * @param {import('node:test').TestContext} t
 * @param {(string|null)[]} labels
 */
async function labelledMealie(t, labels) {
  const recipe = {
    labels, updatedAt: '2026-01-01T00:00:00Z', fetched: 0, nutrition: /** @type {object|undefined} */ (undefined),
    titles: /** @type {(string|null)[]} */ ([]),
    ingredients: () => /** @type {{ name: string, quantity: string|null, category: string }[]} */ ([]),
    categories: () => recipe.ingredients().map((i) => i.category),
  };
  const server = http.createServer((req, res) => {
    const url = String(req.url);
    /** @type {object} */
    let body = { groupSlug: 'home' };
    if (url.startsWith('/api/recipes?')) {
      body = { items: [{ id: 'uuid-l', slug: 'l', updatedAt: recipe.updatedAt }], total_pages: 1 };
    } else if (url === '/api/recipes/l') {
      recipe.fetched++;
      body = {
        id: 'uuid-l', slug: 'l', name: 'Labels', updatedAt: recipe.updatedAt, nutrition: recipe.nutrition,
        recipeIngredient: recipe.labels.map((name, i) => ({ title: recipe.titles[i], food: { name: `item-${i}`, label: name && { name } } })),
      };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const before = process.env.RECIPE_PROVIDER_ALLOW_PRIVATE_NETWORK;
  process.env.RECIPE_PROVIDER_ALLOW_PRIVATE_NETWORK = 'true';
  t.after(() => {
    server.close();
    if (before === undefined) delete process.env.RECIPE_PROVIDER_ALLOW_PRIVATE_NETWORK;
    else process.env.RECIPE_PROVIDER_ALLOW_PRIVATE_NETWORK = before;
  });
  const accountId = newAccount('Labels');
  conn.prepare('UPDATE recipe_provider_accounts SET base_url = ? WHERE id = ?')
    .run(`http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`, accountId);
  recipe.ingredients = () => ingredientsFor(accountId, 'uuid-l');
  return recipe;
}

/** Eigene Kategorien und Sprache nur fuer diesen Test; danach wieder der Ausgangsstand. */
function household(/** @type {import('node:test').TestContext} */ t, { language = '', categories = /** @type {string[]} */ ([]) } = {}) {
  const rows = /** @type {any[]} */ (conn.prepare('SELECT * FROM shopping_categories').all());
  t.after(() => {
    conn.prepare('DELETE FROM shopping_categories').run();
    const restore = conn.prepare('INSERT INTO shopping_categories (id, name, icon, sort_order, created_at) VALUES (?, ?, ?, ?, ?)');
    for (const r of rows) restore.run(r.id, r.name, r.icon, r.sort_order, r.created_at);
    conn.prepare("DELETE FROM sync_config WHERE key = 'language'").run();
  });
  if (language) conn.prepare("INSERT INTO sync_config (key, value) VALUES ('language', ?)").run(language);
  categories.forEach(addCategory);
}

function addCategory(/** @type {string} */ name) {
  conn.prepare("INSERT INTO shopping_categories (name, icon, sort_order) SELECT ?, 'tag', MAX(sort_order) + 1 FROM shopping_categories").run(name);
}

const categoryNames = () => conn.prepare('SELECT name FROM shopping_categories ORDER BY sort_order').all().map((/** @type {any} */ r) => r.name);

test('Label mit dem Namen einer Kategorie: Schreibung und Randleerzeichen egal, sonst wie bisher, nie eine neue Kategorie (#3790)', async (t) => {
  household(t, { categories: ['Asia', ' Gewürze ', 'Öle', 'Straße', 'Brot'] });
  const before = categoryNames();
  const mealie = await labelledMealie(t, ['  asIA ', 'GEWÜRZE', 'öle', 'STRASSE', 'Brot', 'Exotisch', null]);
  await sync.sync();
  assert.deepEqual(mealie.categories(), ['Asia', ' Gewürze ', 'Öle', 'Straße', 'Brot', 'Sonstiges', 'Sonstiges']);
  assert.deepEqual(categoryNames(), before);
});

test('Eingebaute Kategorie: Label trifft den gespeicherten Namen und den, den der Haushalt liest (#3790)', async (t) => {
  household(t, { language: 'en' });
  const mealie = await labelledMealie(t, ['fruit & vegetables', 'Backwaren', 'Frutta e verdura']);
  await sync.sync();
  assert.deepEqual(mealie.categories(), ['Obst & Gemüse', 'Backwaren', 'Sonstiges']);
});

test('Umbenannte eingebaute Kategorie: nur der neue Name trifft, eine gleichnamige eigene geht der Uebersetzung vor (#3790)', async (t) => {
  household(t, { language: 'en', categories: ['Dairy'] });
  conn.prepare("UPDATE shopping_categories SET name = 'Loaves' WHERE name = 'Backwaren'").run();
  const mealie = await labelledMealie(t, ['loaves', 'Bakery', 'Dairy']);
  await sync.sync();
  assert.deepEqual(mealie.categories(), ['Loaves', 'Sonstiges', 'Dairy']);
});

test('Zwei Kategorien, die sich nur in der Schreibung unterscheiden: die genaue gewinnt, sonst die erste der Liste (#3790)', async (t) => {
  household(t, { categories: ['Öko', 'öko'] });
  const mealie = await labelledMealie(t, ['öko', 'Öko', 'ÖKO']);
  await sync.sync();
  assert.deepEqual(mealie.categories(), ['öko', 'Öko', 'Öko']);
});

test('Neue Kategorie: der naechste Lauf holt das unveraenderte Rezept, die Einkaufsliste bleibt, danach Ruhe (#3790)', async (t) => {
  household(t);
  const mealie = await labelledMealie(t, ['Asia']);
  await sync.sync();
  assert.deepEqual(mealie.categories(), ['Sonstiges']);
  const list = Number(conn.prepare("INSERT INTO shopping_lists (name, created_by) VALUES ('L', ?)").run(OWNER).lastInsertRowid);
  const handOver = () => handOverToShoppingList(conn, list, mealie.ingredients());
  const onList = () => conn.prepare('SELECT category FROM shopping_items WHERE list_id = ? ORDER BY id').all(list).map((/** @type {any} */ r) => r.category);
  handOver();

  addCategory('Asia');
  await sync.sync();
  assert.deepEqual(mealie.categories(), ['Asia']);
  assert.deepEqual(onList(), ['Sonstiges'], 'was schon auf der Liste steht, bleibt');
  conn.prepare('DELETE FROM shopping_items WHERE list_id = ?').run(list);
  handOver();
  assert.deepEqual(onList(), ['Asia']);

  await sync.sync();
  assert.equal(mealie.fetched, 2, 'ohne Aenderung kein weiterer Abruf');
});

test('Kategorie umbenannt oder geloescht: ein Lauf nimmt das nicht zurueck (#3790)', async (t) => {
  household(t, { categories: ['Asia', 'Weg'] });
  const mealie = await labelledMealie(t, ['Asia', 'Weg']);
  await sync.sync();
  // Was routes/shopping/categories.ts beim Umbenennen und Loeschen tut.
  const move = (/** @type {string} */ from, /** @type {string} */ to) => conn.prepare('UPDATE recipe_ingredients SET category = ? WHERE category = ?').run(to, from);
  conn.prepare("UPDATE shopping_categories SET name = 'Fernost' WHERE name = 'Asia'").run();
  move('Asia', 'Fernost');
  conn.prepare("DELETE FROM shopping_categories WHERE name = 'Weg'").run();
  move('Weg', 'Obst & Gemüse');
  await sync.sync();
  assert.equal(mealie.fetched, 2);
  assert.deepEqual(mealie.categories(), ['Fernost', 'Obst & Gemüse']);

  // Aendert sich das Rezept bei Mealie, wird wie bisher neu geraten.
  mealie.updatedAt = '2026-02-01T00:00:00Z';
  await sync.sync();
  assert.deepEqual(mealie.categories(), ['Sonstiges', 'Sonstiges']);
});

test('Kategorie waehrend der Detailabrufe geloescht: ihr Name kommt nicht zurueck (#3790)', async (t) => {
  household(t, { categories: ['Kurz'] });
  const accountId = newAccount('LabelRennen');
  _setAdapterFactory(() => ({
    ...fakeAdapter([{ id: 'uuid-k', ref: 'k', updatedAt: '2026-01-01T00:00:00Z' }], {})(),
    mirrorFormat: 6,
    matchesLabels: true,
    getRecipe: async () => {
      conn.prepare("DELETE FROM shopping_categories WHERE name = 'Kurz'").run();
      return {
        id: 'uuid-k', updatedAt: '2026-01-01T00:00:00Z', slug: 'k', title: 'K', hasImage: false,
        ingredients: [{ name: 'x', quantity: null, category: 'Sonstiges', label: 'Kurz' }],
      };
    },
  }));
  await sync.sync();
  assert.deepEqual(ingredientsFor(accountId, 'uuid-k').map((/** @type {any} */ i) => i.category), ['Sonstiges']);
});
