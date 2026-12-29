/**
 * Modul: Aus dem Vorrat nehmen in der Oberflaeche (#3288)
 * Zweck: `POST /recipes/:id/take-from-pantry` bucht ab - geht die Antwort
 *        verloren, weiss der Browser nicht, ob abgebucht wurde. Ein zweiter
 *        Tipp darf dann nicht noch einmal abziehen. Darum geht jeder Versuch
 *        mit einem `Idempotency-Key` raus (server/middleware/idempotency.js),
 *        nach der Regel der Einzelabbuchung in public/pages/pantry/ (#1891):
 *          - derselbe Schluessel, solange der Ausgang offen ist (Netz, 5xx,
 *            408/429, 409 `idempotency_in_progress`);
 *          - ein neuer nach bekanntem Ergebnis (Erfolg oder klare Absage)
 *            und fuer andere Mengen (andere Portionen).
 *        Gemessen am echten Handler: was zaehlt, ist der Header am Aufruf.
 *
 * Ausführen: npm run test:recipe-take-from-pantry-ui
 */
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };
globalThis.window = globalThis.window ?? {};
globalThis.window.yuvomi = { ...globalThis.window.yuvomi, showToast() {} };
/** The page reads its API stub from here (test-browser-loader.mjs). */
const G = /** @type {any} */ (globalThis);

globalThis.CSS = globalThis.CSS ?? { escape: (/** @type {string} */ value) => String(value) };
const { litDocument } = await import('./lit-markup.js');
const { installMiniDom } = await import('./mini-dom.js');
installMiniDom();

const { setPermissions, clearPermissions } = await import('../public/permissions.ts');
const { __test: recipes } = await import('../public/pages/recipes/index.ts');

const RECIPE = {
  id: 7,
  servings: 2,
  ingredients: [
    { id: 71, name: 'Mehl', quantity: '200 g', pantry_product_id: 3 },
    { id: 72, name: 'Eier', quantity: '2', pantry_product_id: 4 },
  ],
};

const fail = (/** @type {number} */ status, /** @type {any} */ data = {}) => () => {
  throw Object.assign(new Error('x'), { status, data });
};
const ok = () => ({ data: { taken: [], skipped: [], changes: [] } });

test('#3288: every take goes out with an Idempotency-Key - kept while the outcome is open, new after a known result or other servings', async () => {
  setPermissions({ admin: false, modules: { meals: 'write', pantry: 'write' }, widgets: {}, capabilities: {} });
  /** @type {Array<{ path: string, body: any, key: string | undefined }>} */
  const sent = [];
  /** @type {Array<() => any>} */
  const answers = [];
  const before = G.__apiStub;
  G.__apiStub = {
    post: async (/** @type {string} */ path, /** @type {any} */ body, /** @type {any} */ opts) => {
      sent.push({ path, body, key: opts?.headers?.['Idempotency-Key'] });
      return answers.shift()?.();
    },
    get: async () => ({ data: [] }),
  };
  recipes.setContainerForTest(document.createElement('div'));
  const take = () => recipes.takeRecipeFromPantry(RECIPE, null);
  try {
    answers.push(fail(0), fail(503), fail(429), fail(409, { reason: 'idempotency_in_progress' }), ok);
    for (let i = 0; i < 5; i += 1) await take();
    assert.equal(sent.length, 5);
    assert.ok(sent.every((s) => s.path === `/recipes/${RECIPE.id}/take-from-pantry`));
    const first = sent[0].key;
    assert.match(String(first), /^[0-9a-f]{32}$/, 'a key goes with the first take');
    assert.deepEqual(sent.map((s) => s.key), [first, first, first, first, first],
      'network, 5xx, 429 and "still running": the same key, so a take that was booked is not booked again');

    // Booked and answered: the next tap is a new take (cooked again).
    answers.push(ok);
    await take();
    assert.notEqual(sent[5].key, first, 'a known result frees the key');

    // A clear refusal booked nothing: a new tap is a new take.
    const beforeRefusal = sent[5].key;
    answers.push(fail(0), fail(403), ok);
    await take();
    assert.notEqual(sent[6].key, beforeRefusal);
    const open = sent[6].key;
    await take();
    assert.equal(sent[7].key, open, 'open outcome: same key');
    await take();
    assert.notEqual(sent[8].key, open, 'after the 403 a new key');

    // Other servings after an open outcome are other quantities: another take.
    answers.push(fail(0), ok);
    await take();
    const unscaled = sent[9].key;
    recipes.state.servingsChoice.set(RECIPE.id, 4);
    await take();
    assert.deepEqual(sent[10].body.quantities, ['400 g', '4']);
    assert.notEqual(sent[10].key, unscaled, 'another amount is another take, with its own key');
  } finally {
    recipes.state.servingsChoice.delete(RECIPE.id);
    G.__apiStub = before;
    clearPermissions();
  }
});

test('#3288: a kept key is not reused for an edited recipe, nor after the retry window', async () => {
  setPermissions({ admin: false, modules: { meals: 'write', pantry: 'write' }, widgets: {}, capabilities: {} });
  /** @type {Array<string | undefined>} */
  const keys = [];
  /** @type {Array<() => any>} */
  const answers = [];
  const before = G.__apiStub;
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  G.__apiStub = {
    post: async (/** @type {string} */ _path, /** @type {any} */ _body, /** @type {any} */ opts) => {
      keys.push(opts?.headers?.['Idempotency-Key']);
      return answers.shift()?.();
    },
    get: async () => ({ data: [] }),
  };
  recipes.setContainerForTest(document.createElement('div'));
  const recipe = structuredClone(RECIPE);
  recipe.id = 8;
  try {
    // Offener Ausgang, dann wird das Rezept bearbeitet: der Rumpf ist bei
    // Faktor 1 beide Male `{}`, die Abbuchung aber eine andere.
    answers.push(fail(0), ok);
    await recipes.takeRecipeFromPantry(recipe, null);
    recipe.ingredients[0].quantity = '300 g';
    await recipes.takeRecipeFromPantry(recipe, null);
    assert.notEqual(keys[1], keys[0], 'an edited recipe is another take');

    // Offener Ausgang, und erst lange danach der naechste Tipp (das Tablet in
    // der Kueche am naechsten Tag): das ist neues Kochen, keine Wiederholung.
    answers.push(fail(0), fail(0), ok);
    await recipes.takeRecipeFromPantry(recipe, null);
    now += 60 * 1000;
    await recipes.takeRecipeFromPantry(recipe, null);
    assert.equal(keys[3], keys[2], 'within the window: the same take');
    now += 10 * 60 * 1000;
    await recipes.takeRecipeFromPantry(recipe, null);
    assert.notEqual(keys[4], keys[2], 'after the window a new key');
  } finally {
    Date.now = realNow;
    G.__apiStub = before;
    clearPermissions();
  }
});

test('Codex P2: the retry window starts at the last unknown outcome, not at the first send', async () => {
  setPermissions({ admin: false, modules: { meals: 'write', pantry: 'write' }, widgets: {}, capabilities: {} });
  /** @type {Array<string | undefined>} */
  const keys = [];
  const before = G.__apiStub;
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  let call = 0;
  G.__apiStub = {
    post: async (/** @type {string} */ _path, /** @type {any} */ _body, /** @type {any} */ opts) => {
      keys.push(opts?.headers?.['Idempotency-Key']);
      call += 1;
      // Die erste Abbuchung haengt drei Minuten, dann reisst die Verbindung.
      if (call === 1) { now += 3 * 60 * 1000; return fail(0)(); }
      return ok();
    },
    get: async () => ({ data: [] }),
  };
  recipes.setContainerForTest(document.createElement('div'));
  const recipe = structuredClone(RECIPE);
  recipe.id = 12;
  try {
    await recipes.takeRecipeFromPantry(recipe, null);
    await recipes.takeRecipeFromPantry(recipe, null);
    assert.equal(keys[1], keys[0], 'a retry right after a stalled failure is the same take');
  } finally {
    Date.now = realNow;
    G.__apiStub = before;
    clearPermissions();
  }
});

test('overlapping takes: the first answer never touches the entry of the second take', async () => {
  setPermissions({ admin: false, modules: { meals: 'write', pantry: 'write' }, widgets: {}, capabilities: {} });
  /** @type {Array<string | undefined>} */
  const keys = [];
  /** @type {Array<(fn: () => any) => void>} */
  const settle = [];
  const before = G.__apiStub;
  G.__apiStub = {
    post: (/** @type {string} */ _path, /** @type {any} */ _body, /** @type {any} */ opts) => {
      keys.push(opts?.headers?.['Idempotency-Key']);
      return new Promise((resolve, reject) => {
        settle.push((fn) => { try { resolve(fn()); } catch (err) { reject(err); } });
      });
    },
    get: async () => ({ data: [] }),
  };
  recipes.setContainerForTest(document.createElement('div'));
  const first = structuredClone(RECIPE);
  first.id = 13;
  const second = structuredClone(first);
  second.ingredients[0].quantity = '300 g';
  try {
    // Zwei Abbuchungen desselben Rezepts mit verschiedenen Mengen laufen
    // gleichzeitig (zwei Knoepfe). Die erste wird klar abgelehnt, die zweite
    // endet offen: ihr Schluessel muss bleiben.
    const a = recipes.takeRecipeFromPantry(first, null);
    const b = recipes.takeRecipeFromPantry(second, null);
    await Promise.resolve();
    settle[0](fail(400));
    await a;
    settle[1](fail(0));
    await b;
    const c = recipes.takeRecipeFromPantry(second, null);
    await Promise.resolve();
    settle[2](ok);
    await c;
    assert.notEqual(keys[1], keys[0]);
    assert.equal(keys[2], keys[1], 'the open second take keeps its key');
  } finally {
    G.__apiStub = before;
    clearPermissions();
  }
});

test('#3288: 409 recipes_ingredients_changed - the changed recipe is shown, and the next tap is a new take', async () => {
  setPermissions({ admin: false, modules: { meals: 'write', pantry: 'write' }, widgets: {}, capabilities: {} });
  /** @type {Array<string | undefined>} */
  const keys = [];
  const recipe = structuredClone(RECIPE);
  recipe.id = 9;
  // Dieselben Zutaten: der neue Schluessel kommt aus der klaren Antwort, nicht
  // aus einem anderen Rumpf.
  const fresh = structuredClone(recipe);
  /** @type {Array<() => any>} */
  const answers = [fail(409, { reason: 'recipes_ingredients_changed', recipe: fresh }), ok];
  const before = G.__apiStub;
  G.__apiStub = {
    post: async (/** @type {string} */ _path, /** @type {any} */ _body, /** @type {any} */ opts) => {
      keys.push(opts?.headers?.['Idempotency-Key']);
      return answers.shift()?.();
    },
    get: async () => ({ data: [] }),
  };
  const container = document.createElement('div');
  // Die Seite steht noch (stillShown): nur dann zeigt sie das neue Rezept.
  Object.defineProperty(container, 'isConnected', { value: true, configurable: true });
  recipes.setContainerForTest(container);
  /** The page state, loose like the `__test` surface it comes from. */
  const pageState = /** @type {any} */ (recipes.state);
  const savedRecipes = pageState.recipes;
  pageState.recipes = [recipe];
  try {
    await recipes.takeRecipeFromPantry(recipe, null);
    assert.equal(pageState.recipes[0], fresh, 'the list holds the recipe as the server has it now');
    // A 409 is a known answer: nothing was taken, the next tap is its own take.
    await recipes.takeRecipeFromPantry(fresh, null);
    assert.equal(keys.length, 2);
    assert.notEqual(keys[1], keys[0]);
  } finally {
    pageState.recipes = savedRecipes;
    G.__apiStub = before;
    clearPermissions();
  }
});

test('Codex P2: other servings never send a quantity the scaler could not scale ("eine Prise" stays unscaled)', async () => {
  setPermissions({ admin: false, modules: { meals: 'write', pantry: 'write' }, widgets: {}, capabilities: {} });
  /** @type {any[]} */
  const bodies = [];
  const before = G.__apiStub;
  G.__apiStub = {
    post: async (/** @type {string} */ _path, /** @type {any} */ body) => { bodies.push(body); return ok(); },
    get: async () => ({ data: [] }),
  };
  recipes.setContainerForTest(document.createElement('div'));
  const recipe = {
    id: 10, servings: 2,
    ingredients: [
      { id: 101, name: 'Milch', quantity: '½ l', pantry_product_id: 5 },
      { id: 102, name: 'Mehl', quantity: '1 1/2 kg', pantry_product_id: 6 },
      { id: 103, name: 'Salz', quantity: 'eine Prise', pantry_product_id: 7 },
    ],
  };
  try {
    recipes.state.servingsChoice.set(recipe.id, 4);
    await recipes.takeRecipeFromPantry(recipe, null);
    // "½ l" rechnet der Skalierer seit #3310 mit (Unicode-Bruchzeichen), "1 1/2
    // kg" ist der schon laenger erkannte gemischte ASCII-Bruch - beide gehen
    // als skalierte Menge hinaus. "eine Prise" bleibt unverstanden stehen; als
    // Menge hinausgeschickt zoege der Server die UNGESKALIERTE Zeile ab, darum
    // geht sie als null hinaus (der Server ueberspringt sie als no_amount) -
    // nichts wird geraten.
    assert.deepEqual(bodies[0].quantities, ['1 l', '3 kg', null]);
  } finally {
    recipes.state.servingsChoice.delete(recipe.id);
    G.__apiStub = before;
    clearPermissions();
  }
});

test('Codex P2: the first confirmed match puts "take from pantry" into the open detail', () => {
  setPermissions({ admin: false, modules: { meals: 'write', pantry: 'write' }, widgets: {}, capabilities: {} });
  /** @type {{ id: number, servings: number, ingredients: { id: number, name: string, quantity: string, pantry_product_id: number | null }[] }} */
  const recipe = { id: 11, servings: 2, ingredients: [{ id: 111, name: 'Reis', quantity: '200 g', pantry_product_id: null }] };
  /** @type {any[]} */
  const children = [];
  const link = { tagName: 'A' };
  const bar = {
    // Seit PR 2c entsteht der Knopf mit lit-html im Dokument der Leiste.
    ownerDocument: litDocument,
    querySelector: (/** @type {string} */ sel) => (sel.includes('take-from-pantry')
      ? children.find((c) => c.dataset?.action === 'take-from-pantry') ?? null
      : sel.startsWith('a') ? link : null),
    insertBefore: (/** @type {any} */ node, /** @type {any} */ ref) => { children.push(node); assert.equal(ref, link); },
    appendChild: (/** @type {any} */ node) => { children.push(node); },
  };
  /** The page and an open sheet are both searched through the document: only the lookups the sync makes. */
  const before = document.querySelectorAll;
  document.querySelectorAll = /** @type {any} */ ((/** @type {string} */ sel) => (
    sel.startsWith('.recipe-detail__actions') && sel.includes('"11"') ? [bar] : []));
  try {
    recipe.ingredients[0].pantry_product_id = 4;
    recipes.renderIngredientSections(recipe);
    const added = children.find((c) => c.dataset?.action === 'take-from-pantry');
    assert.ok(added, 'the button appears with the first match');
    assert.equal(added.dataset.id, '11');

    // Ohne Zuordnung geht er wieder.
    let removed = false;
    added.remove = () => { removed = true; children.splice(children.indexOf(added), 1); };
    recipe.ingredients[0].pantry_product_id = null;
    recipes.renderIngredientSections(recipe);
    assert.equal(removed, true, 'and goes with the last one');
  } finally {
    document.querySelectorAll = before;
    clearPermissions();
  }
});

test('Codex P2: a 200 whose body never arrived keeps the key - the take may be booked', async () => {
  setPermissions({ admin: false, modules: { meals: 'write', pantry: 'write' }, widgets: {}, capabilities: {} });
  /** @type {Array<string | undefined>} */
  const keys = [];
  // api.js: bricht die Verbindung nach den Kopfzeilen ab, liefert apiFetch()
  // fuer den unlesbaren Rumpf `null` unter einem 200.
  /** @type {Array<() => any>} */
  const answers = [() => null, ok];
  const before = G.__apiStub;
  G.__apiStub = {
    post: async (/** @type {string} */ _path, /** @type {any} */ _body, /** @type {any} */ opts) => {
      keys.push(opts?.headers?.['Idempotency-Key']);
      return answers.shift()?.();
    },
    get: async () => ({ data: [] }),
  };
  recipes.setContainerForTest(document.createElement('div'));
  const recipe = structuredClone(RECIPE);
  recipe.id = 12;
  try {
    await recipes.takeRecipeFromPantry(recipe, null);
    await recipes.takeRecipeFromPantry(recipe, null);
    assert.equal(keys.length, 2);
    assert.equal(keys[1], keys[0], 'no receipt read: the same key, so the server replays instead of taking twice');
  } finally {
    G.__apiStub = before;
    clearPermissions();
  }
});
