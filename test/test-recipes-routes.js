/**
 * Test: Rezepte-Routen (Härtung, Coverage-Track)
 * Zweck: End-to-End über den echten Recipes-Router - härtet die bislang komplett
 *        ungetestete Route-Schicht ab. Fokus: Validierung (400), Nicht-gefunden
 *        (404), kein Besitzer-Riegel bei PUT/DELETE (#1577: das Modulrecht
 *        genuegt, `meals: read` weist der Modul-Riegel ab - gemessen in
 *        test-recipe-transfer-gate.js), Zutaten-Regeln (leerer Name übersprungen, category-Default
 *        'Sonstiges', quantity leer→null, Längen-Slicing), meal_types-Normalisierung
 *        (Default alle-4, Dedup, Invalides verworfen), Replace-Set der Zutaten bei
 *        PUT und CASCADE-Löschung. Persistenz jeweils per DB-Assertion belegt.
 * Ausführen: node --test test/test-recipes-routes.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const dbmod = await import('../server/db.js');
const { default: recipesRouter } = await import('../server/routes/recipes.js');
// Der Einkaufs-Router hängt mit drin, weil die Rücknahme eines Transfers über
// ihn läuft (POST /shopping/items/undo-transfer) - ohne ihn wäre nur die halbe
// Handlung getestet.
const { default: shoppingRouter } = await import('../server/routes/shopping/index.ts');
// Der Planer traegt die Bildversion des Rezepts mit (#2048) - gemessen am echten
// Meals-Router, nicht an seinem SQL-Text.
const { default: mealsRouter } = await import('../server/routes/meals.js');
const recipeProviders = await import('../server/services/recipe-providers/index.js');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const db = dbmod.get();

const OWNER = db.prepare(`INSERT INTO users (username, display_name, avatar_color, password_hash, role) VALUES ('owner','Owner','#112233','x','member')`).run().lastInsertRowid;
const ADMIN = db.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES ('admin','Admin','x','admin')`).run().lastInsertRowid;
const MEMBER2 = db.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES ('member2','Member Zwei','x','member')`).run().lastInsertRowid;

// Aktueller Akteur wird zur Request-Zeit gelesen → pro Test umschaltbar.
let actor = { id: OWNER, role: 'member' };
const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(defaultEmptyBody);
app.use((req, _res, next) => {
  req.authUserId = actor.id;
  req.authRole = actor.role;
  req.session = { userId: actor.id, role: actor.role };
  next();
});
// Derselbe Router noch einmal unter seinem echten Pfad: die MCP-Bruecke ruft
// `/api/v1/recipes` per Loopback auf (#2197), und genau diesen Weg nimmt der
// Test am Ende dieser Datei.
app.use('/api/v1/recipes', recipesRouter);
// The short paths of this suite (`/`, `/:id/...`) reach the router at its real
// prefix: validateRequest() reads the operation from the mount (#2810).
// The meal plan and the shopping list the same way: `/meals...` reaches it at
// `/api/v1/meals`, `/shopping...` at `/api/v1/shopping`.
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
  if (/^\/(meals|shopping)(\/|\?|$)/.test(req.url)) req.url = `/api/v1${req.url}`;
  else if (!/^\/(shopping|api\/v1)(\/|\?|$)/.test(req.url)) req.url = `/api/v1/recipes${req.url}`;
  next();
});
app.use('/api/v1/recipes', recipesRouter);
app.use('/api/v1/meals', mealsRouter);
app.use('/api/v1/shopping', shoppingRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}`)));
test.after(() => server.close());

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

function ingredientRows(recipeId) {
  return db.prepare('SELECT name, quantity, category FROM recipe_ingredients WHERE recipe_id = ? ORDER BY id ASC').all(recipeId);
}

// --------------------------------------------------------------------------
// GET / (Liste)
// --------------------------------------------------------------------------
test('GET /: leere Sammlung → leeres Array', async () => {
  const r = await call('GET', '/');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data, []);
});

// --------------------------------------------------------------------------
// POST / (Anlegen + Validierung + Zutaten-Regeln)
// --------------------------------------------------------------------------
test('POST /: fehlender Titel → 400', async () => {
  const r = await call('POST', '/', { title: '  ' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /^title /);
});

test('POST /: legt Rezept an; created_by, 201, meal_types-Default = alle vier', async () => {
  const r = await call('POST', '/', { title: 'Pfannkuchen' });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.title, 'Pfannkuchen');
  // meal_types weggelassen → Normalisierung liefert alle vier Keys.
  assert.deepEqual(r.body.data.meal_types, ['breakfast', 'lunch', 'dinner', 'snack']);
  assert.deepEqual(r.body.data.ingredients, []);
  const row = db.prepare('SELECT created_by, meal_types FROM recipes WHERE id = ?').get(r.body.data.id);
  assert.equal(row.created_by, OWNER);
  assert.equal(row.meal_types, 'breakfast,lunch,dinner,snack');
});

test('POST /: meal_types werden dedupliziert und Ungültiges verworfen', async () => {
  const r = await call('POST', '/', { title: 'Nudeln', meal_types: ['lunch', 'lunch', 'pizza', 'dinner'] });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.data.meal_types, ['lunch', 'dinner']);
  const row = db.prepare('SELECT meal_types FROM recipes WHERE id = ?').get(r.body.data.id);
  assert.equal(row.meal_types, 'lunch,dinner');
});


test('POST /: Zutaten-Regeln - leerer Name übersprungen, quantity leer→null, category-Default, Slicing', async () => {
  const longName = 'N'.repeat(250);
  const longQty = 'Q'.repeat(150);
  const r = await call('POST', '/', {
    title: 'Zutatenprobe',
    ingredients: [
      { name: '  Mehl  ', quantity: '  ', category: '' },   // quantity→null, category→'Sonstiges'
      { name: '   ', quantity: '1 EL', category: 'Backen' }, // leerer Name → übersprungen
      { name: longName, quantity: longQty, category: 'Sonstiges' }, // Slicing MAX_TITLE/MAX_SHORT
    ],
  });
  assert.equal(r.status, 201);
  const rows = ingredientRows(r.body.data.id);
  assert.equal(rows.length, 2); // leerer Name wurde nicht eingefügt
  assert.deepEqual(rows[0], { name: 'Mehl', quantity: null, category: 'Sonstiges' });
  assert.equal(rows[1].name.length, 200); // MAX_TITLE
  assert.equal(rows[1].quantity.length, 100); // MAX_SHORT
});

test('POST /: zu lange Notizen → 400 (kein Rezept angelegt)', async () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM recipes').get().n;
  const r = await call('POST', '/', { title: 'X', notes: 'a'.repeat(5001) });
  assert.equal(r.status, 400);
  const after = db.prepare('SELECT COUNT(*) AS n FROM recipes').get().n;
  assert.equal(after, before);
});

// --------------------------------------------------------------------------
// preparation (#1751): eine Klartextspalte, ein Schritt je Zeile
// --------------------------------------------------------------------------
const preparationOf = async (/** @type {number} */ id) => (await call('GET', '/')).body.data
  .find((/** @type {{ id: number }} */ r) => r.id === id).preparation;

test('preparation: gespeichert und gelesen; fehlt das Feld beim PUT, bleibt es; null oder leer loescht (#1751)', async () => {
  const created = await call('POST', '/', { title: 'Zubereitet', preparation: '  Zwiebeln hacken.\nAnbraten.  ' });
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  assert.equal(created.body.data.preparation, 'Zwiebeln hacken.\nAnbraten.');
  assert.equal(await preparationOf(id), 'Zwiebeln hacken.\nAnbraten.');

  // Ein Client, der das Feld noch nicht kennt, darf es nicht abraeumen.
  assert.equal((await call('PUT', `/${id}`, { title: 'Zubereitet' })).body.data.preparation, 'Zwiebeln hacken.\nAnbraten.');
  assert.equal((await call('PUT', `/${id}`, { title: 'Zubereitet', preparation: 'Kochen.' })).body.data.preparation, 'Kochen.');
  for (const empty of [null, '   ']) {
    await call('PUT', `/${id}`, { title: 'Zubereitet', preparation: 'x' });
    assert.equal((await call('PUT', `/${id}`, { title: 'Zubereitet', preparation: empty })).body.data.preparation, null);
  }
  db.prepare('DELETE FROM recipes WHERE id = ?').run(id);
});

test('preparation: ueber 20000 Zeichen ist 400 und schreibt nichts (#1751)', async () => {
  const ok = await call('POST', '/', { title: 'Lang', preparation: 'a'.repeat(20000) });
  assert.equal(ok.status, 201);
  const id = ok.body.data.id;
  const before = db.prepare('SELECT COUNT(*) AS n FROM recipes').get().n;
  assert.equal((await call('POST', '/', { title: 'X', preparation: 'a'.repeat(20001) })).status, 400);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM recipes').get().n, before);
  assert.equal((await call('PUT', `/${id}`, { title: 'Lang', preparation: 'a'.repeat(20001) })).status, 400);
  db.prepare('DELETE FROM recipes WHERE id = ?').run(id);
});

// --------------------------------------------------------------------------
// GET / (Aggregation, Join, Sortierung)
// --------------------------------------------------------------------------
test('GET /: Creator-Join, Zutaten aggregiert, NOCASE-Sortierung, meal_types normalisiert', async () => {
  // Frische Sicht: aktuelle Titel u.a. "Nudeln", "Pfannkuchen", "Zutatenprobe".
  const r = await call('GET', '/');
  assert.equal(r.status, 200);
  const titles = r.body.data.map((x) => x.title);
  // Zu diesem Zeitpunkt existieren exakt diese drei Rezepte; NOCASE-ASC ist
  // deterministisch (kein JS-Kollations-Orakel, das von SQLite abweichen könnte).
  assert.deepEqual(titles, ['Nudeln', 'Pfannkuchen', 'Zutatenprobe']);
  const probe = r.body.data.find((x) => x.title === 'Zutatenprobe');
  assert.equal(probe.creator_name, 'Owner');
  assert.equal(probe.creator_color, '#112233');
  assert.equal(probe.ingredients.length, 2);
  assert.ok(Array.isArray(probe.meal_types));
});

test('GET /: gleich betitelte Rezepte stehen aufsteigend nach id (#2804)', async () => {
  // Eingefuegt als 9002, 9003, 9001: nur der id-Schluessel bringt sie in id-Reihenfolge.
  const tieIds = [9002, 9003, 9001];
  for (const id of tieIds) {
    db.prepare('INSERT INTO recipes (id, title, created_by) VALUES (?, ?, ?)').run(id, 'Gleichstand', OWNER);
  }
  try {
    const r = await call('GET', '/');
    assert.equal(r.status, 200);
    const rows = /** @type {Array<{ id: number, title: string }>} */ (r.body.data);
    const ids = rows.filter((x) => x.title === 'Gleichstand').map((x) => x.id);
    assert.deepEqual(ids, [9001, 9002, 9003]);
  } finally {
    db.prepare(`DELETE FROM recipes WHERE id IN (${tieIds.join(', ')})`).run();
  }
});

// --------------------------------------------------------------------------
// PUT /:id (Validierung, Auth-Gate, Replace-Set)
// --------------------------------------------------------------------------
test('PUT /:id: ungültige ID (0) → 400', async () => {
  const r = await call('PUT', '/0', { title: 'egal' });
  assert.equal(r.status, 400);
});

test('PUT /:id: nicht existent → 404', async () => {
  const r = await call('PUT', '/999999', { title: 'egal' });
  assert.equal(r.status, 404);
});

// #1577 (Entscheidung 30.09.2026): Rezepte gehoeren dem Haushalt. Wer das
// Modul schreiben darf, bearbeitet jedes Rezept - kein Besitzer-Riegel, und
// ausdruecklich auch fuer ein Mitglied ohne Admin-Rolle, denn die Regel ist
// das Modulrecht, nicht die Rolle. `meals: read` weist der Modul-Riegel in
// server/index.js ab (test-recipe-transfer-gate.js, echte Gates).
for (const who of [{ id: MEMBER2, role: 'member', label: 'anderes Mitglied' }, { id: ADMIN, role: 'admin', label: 'Admin' }]) {
  test(`PUT /:id: ${who.label} bearbeitet ein fremdes Rezept samt Zutaten (#1577)`, async () => {
    const own = await call('POST', '/', { title: 'Owners Rezept', notes: 'alt', ingredients: [{ name: 'Mehl' }] });
    const id = own.body.data.id;
    actor = { id: who.id, role: who.role };
    const r = await call('PUT', `/${id}`, { title: 'Verbessert', notes: 'neu', ingredients: [{ name: 'Dinkelmehl' }] });
    actor = { id: OWNER, role: 'member' };
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const row = db.prepare('SELECT title, notes, created_by FROM recipes WHERE id = ?').get(id);
    assert.equal(row.title, 'Verbessert');
    assert.equal(row.notes, 'neu');
    assert.equal(row.created_by, OWNER, 'wer es angelegt hat, bleibt stehen');
    assert.deepEqual(ingredientRows(id).map((x) => x.name), ['Dinkelmehl']);
  });
}

test('PUT /:id: Eigentümer aktualisiert Felder und ersetzt Zutaten (Replace-Set)', async () => {
  const created = await call('POST', '/', {
    title: 'Alt',
    meal_types: ['breakfast'],
    ingredients: [{ name: 'AltZutat', quantity: '1', category: 'Alt' }],
  });
  const id = created.body.data.id;
  const r = await call('PUT', `/${id}`, {
    title: 'Neu',
    notes: 'frisch',
    meal_types: ['dinner', 'dinner', 'unknown'],
    ingredients: [
      { name: 'NeuA', quantity: '2', category: 'Neu' },
      { name: 'NeuB', quantity: '', category: '' },
    ],
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.title, 'Neu');
  assert.deepEqual(r.body.data.meal_types, ['dinner']);
  const rows = ingredientRows(id);
  assert.equal(rows.length, 2); // AltZutat ist weg (DELETE + Reinsert)
  assert.deepEqual(rows.map((x) => x.name), ['NeuA', 'NeuB']);
  assert.deepEqual(rows[1], { name: 'NeuB', quantity: null, category: 'Sonstiges' });
});

test('PUT /:id: Validierungsfehler → 400', async () => {
  const created = await call('POST', '/', { title: 'ValidBase' });
  const r = await call('PUT', `/${created.body.data.id}`, { title: '' });
  assert.equal(r.status, 400);
});

// --------------------------------------------------------------------------
// DELETE /:id (Validierung, Auth-Gate, CASCADE)
// --------------------------------------------------------------------------
test('DELETE /:id: ungültige ID → 400', async () => {
  const r = await call('DELETE', '/0');
  assert.equal(r.status, 400);
});

test('DELETE /:id: nicht existent → 404', async () => {
  const r = await call('DELETE', '/999999');
  assert.equal(r.status, 404);
});

for (const who of [{ id: MEMBER2, role: 'member', label: 'anderes Mitglied' }, { id: ADMIN, role: 'admin', label: 'Admin' }]) {
  test(`DELETE /:id: ${who.label} löscht ein fremdes Rezept → 204 (#1577)`, async () => {
    const own = await call('POST', '/', { title: 'Fremd gelöscht', ingredients: [{ name: 'Z' }] });
    const id = own.body.data.id;
    actor = { id: who.id, role: who.role };
    const r = await call('DELETE', `/${id}`);
    actor = { id: OWNER, role: 'member' };
    assert.equal(r.status, 204);
    assert.equal(db.prepare('SELECT id FROM recipes WHERE id = ?').get(id), undefined);
    assert.equal(ingredientRows(id).length, 0);
  });
}

test('DELETE /:id: Eigentümer löscht → 204, Zutaten kaskadieren mit', async () => {
  const created = await call('POST', '/', {
    title: 'ToDelete',
    ingredients: [{ name: 'Z1' }, { name: 'Z2' }],
  });
  const id = created.body.data.id;
  assert.equal(ingredientRows(id).length, 2);
  const r = await call('DELETE', `/${id}`);
  assert.equal(r.status, 204);
  assert.equal(db.prepare('SELECT id FROM recipes WHERE id = ?').get(id), undefined);
  assert.equal(ingredientRows(id).length, 0); // CASCADE
});

// --------------------------------------------------------------------------
// POST /:id/to-shopping-list (Zutaten → Einkaufsliste)
// --------------------------------------------------------------------------

function shoppingItems(listId) {
  return db.prepare('SELECT name, quantity, category, is_checked FROM shopping_items WHERE list_id = ? ORDER BY id ASC').all(listId);
}

function newList(name) {
  return db.prepare('INSERT INTO shopping_lists (name, created_by) VALUES (?, ?)').run(name, OWNER).lastInsertRowid;
}

test('POST /:id/to-shopping-list: überträgt Zutaten mit Menge und Kategorie', async () => {
  const listId = newList('Transfer A');
  const created = await call('POST', '/', {
    title: 'Transfer-Rezept',
    ingredients: [
      { name: 'Mehl', quantity: '500 g', category: 'Backen' },
      { name: 'Milch', quantity: '1 l' },
    ],
  });
  const r = await call('POST', `/${created.body.data.id}/to-shopping-list`, { listId });

  assert.equal(r.status, 200);
  assert.deepEqual({ transferred: r.body.data.transferred, skipped: r.body.data.skipped }, { transferred: 2, skipped: 0 });
  assert.deepEqual(r.body.data.added_ids.length, 2);
  const items = shoppingItems(listId);
  assert.equal(items.length, 2);
  assert.equal(items[0].name, 'Mehl');
  assert.equal(items[0].quantity, '500 g');
  assert.equal(items[0].category, 'Backen');
  assert.equal(items[1].category, 'Sonstiges'); // Default greift
});

test('POST /:id/to-shopping-list: mehr Zutaten, als ein Rueckgaengig fasst, sind 400 vor dem Schreiben (#2810)', async () => {
  // Ein gespeichertes Altrezept kann mehr Zutaten tragen, als das Schema heute nimmt.
  const { MAX_SHOPPING_ITEMS } = await import('../server/openapi/array-limits.js');
  const listId = newList('Transfer zu gross');
  const recipe = db.prepare(`INSERT INTO recipes (title, created_by) VALUES ('Riesenrezept', ?)`).run(OWNER).lastInsertRowid;
  const ins = db.prepare(`INSERT INTO recipe_ingredients (recipe_id, name, quantity, category) VALUES (?, ?, NULL, 'Sonstiges')`);
  db.transaction(() => { for (let i = 0; i <= MAX_SHOPPING_ITEMS; i++) ins.run(recipe, `Zutat ${i}`); })();
  const r = await call('POST', `/${recipe}/to-shopping-list`, { listId });
  assert.deepEqual([r.status, r.body], [400, {
    error: `A transfer takes at most ${MAX_SHOPPING_ITEMS} ingredients at a time.`, code: 400,
    reason: 'kitchen_transfer_too_large', params: { limit: MAX_SHOPPING_ITEMS },
  }]);
  assert.equal(shoppingItems(listId).length, 0, 'kein Artikel');
});

test('POST /:id/to-shopping-list: überspringt, was unabgehakt schon auf der Liste liegt', async () => {
  const listId = newList('Transfer B');
  const created = await call('POST', '/', {
    title: 'Doppelt',
    ingredients: [{ name: 'Butter' }, { name: 'Eier' }],
  });
  const id = created.body.data.id;

  const first = await call('POST', `/${id}/to-shopping-list`, { listId });
  assert.equal(first.body.data.transferred, 2);

  // Zweiter Lauf darf die Liste nicht verdoppeln - ein Rezept ist eine Vorlage,
  // die mehrfach gekocht wird, und trägt kein „schon übertragen"-Flag.
  const second = await call('POST', `/${id}/to-shopping-list`, { listId });
  assert.deepEqual(second.body.data, { transferred: 0, skipped: 2, added_ids: [] });
  assert.equal(shoppingItems(listId).length, 2);
});

test('POST /:id/to-shopping-list: abgehakte Artikel blockieren die Übernahme nicht', async () => {
  const listId = newList('Transfer C');
  const created = await call('POST', '/', { title: 'Nachkauf', ingredients: [{ name: 'Salz' }] });
  const id = created.body.data.id;

  await call('POST', `/${id}/to-shopping-list`, { listId });
  db.prepare('UPDATE shopping_items SET is_checked = 1 WHERE list_id = ?').run(listId);

  // Bereits gekauft und abgehakt → beim nächsten Kochen wieder aufnehmen.
  const again = await call('POST', `/${id}/to-shopping-list`, { listId });
  assert.equal(again.body.data.transferred, 1);
  assert.equal(shoppingItems(listId).length, 2);
});

// R23 (D2): die Regel der ganzen Kueche normalisiert wie ingredientMatchKey -
// Raender, Leerraum und Gross-/Kleinschreibung auch jenseits von ASCII.
test('POST /:id/to-shopping-list: "ÖL" auf der Liste deckt " öl " im Rezept (D2)', async () => {
  const listId = newList('Transfer Unicode');
  db.prepare('INSERT INTO shopping_items (list_id, name) VALUES (?, ?)').run(listId, 'ÖL');
  const created = await call('POST', '/', {
    title: 'Unicode', ingredients: [{ name: ' öl ' }, { name: 'Brot  dunkel' }, { name: 'brot dunkel', quantity: '1' }],
  });
  const r = await call('POST', `/${created.body.data.id}/to-shopping-list`, { listId });
  assert.equal(r.body.data.transferred, 1, 'zweimal Brot im Rezept ist EINE Zeile');
  assert.equal(r.body.data.skipped, 1, 'nur das Öl stand schon da');
  assert.deepEqual(shoppingItems(listId).map((i) => i.name), ['ÖL', 'Brot  dunkel']);
});

test('POST /:id/to-shopping-list: Rezept ohne Zutaten → 0/0 statt Fehler', async () => {
  const listId = newList('Transfer D');
  const created = await call('POST', '/', { title: 'Leer', ingredients: [] });
  const r = await call('POST', `/${created.body.data.id}/to-shopping-list`, { listId });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data, { transferred: 0, skipped: 0, added_ids: [] });
});

test('#3792 part 2: single recipe transfer skips ingredients marked usually at home', async () => {
  const listId = newList('Transfer Usual');
  const mark = db.prepare("INSERT INTO shopping_usual_ingredients (ingredient_key, name) VALUES ('pfeffer', 'Pfeffer')").run().lastInsertRowid;
  try {
    const mixed = await call('POST', '/', {
      title: 'Pasta', ingredients: [{ name: 'Nudeln', quantity: '500 g' }, { name: '  pfeffer ' }],
    });
    const r1 = await call('POST', `/${mixed.body.data.id}/to-shopping-list`, { listId });
    assert.equal(r1.status, 200);
    assert.equal(r1.body.data.transferred, 1);
    assert.equal(r1.body.data.skipped, 0);
    assert.equal(r1.body.data.usual_skipped, 1);
    assert.deepEqual(shoppingItems(listId).map((/** @type {any} */ i) => i.name), ['Nudeln']);

    const allUsual = await call('POST', '/', { title: 'Nur Pfeffer', ingredients: [{ name: 'PFEFFER' }, { name: 'Pfeffer', quantity: '1 TL' }] });
    const r2 = await call('POST', `/${allUsual.body.data.id}/to-shopping-list`, { listId });
    assert.equal(r2.status, 200);
    assert.deepEqual(r2.body.data, { transferred: 0, skipped: 0, added_ids: [], usual_skipped: 1 });
  } finally {
    db.prepare('DELETE FROM shopping_usual_ingredients WHERE id = ?').run(mark);
  }
});

test('POST /:id/to-shopping-list: fehlende oder unbekannte Liste → 400/404', async () => {
  const created = await call('POST', '/', { title: 'Ziel', ingredients: [{ name: 'X' }] });
  const id = created.body.data.id;

  const noList = await call('POST', `/${id}/to-shopping-list`, {});
  assert.equal(noList.status, 400);

  const badList = await call('POST', `/${id}/to-shopping-list`, { listId: 999999 });
  assert.equal(badList.status, 404);
});

test('POST /:id/to-shopping-list: unbekanntes Rezept → 404', async () => {
  const listId = newList('Transfer E');
  const r = await call('POST', '/999999/to-shopping-list', { listId });
  assert.equal(r.status, 404);
});

test('POST /:id/to-shopping-list: Nicht-Eigentümer darf übernehmen (kein owner-Gate)', async () => {
  const listId = newList('Transfer F');
  const created = await call('POST', '/', { title: 'Geteilt', ingredients: [{ name: 'Reis' }] });
  const id = created.body.data.id;

  // Rezepte sind Haushaltswissen: wer kocht, darf einkaufen - wie bei
  // PUT/DELETE gibt es keinen Besitzer-Riegel (#1577).
  actor = { id: ADMIN, role: 'admin' };
  const r = await call('POST', `/${id}/to-shopping-list`, { listId });
  actor = { id: OWNER, role: 'member' };
  assert.equal(r.status, 200);
  assert.equal(r.body.data.transferred, 1);
});

// Der Rezept-Transfer ist der Pfad, der am meisten auf einmal ueberträgt - eine
// ganze Zutatenliste, in eine Liste, die der Nutzer gerade nicht ansieht. Ohne
// added_ids gaebe es nichts zurueckzunehmen (Audit 2026-07-30, P1-B).
test('POST /:id/to-shopping-list: added_ids erlauben ein exaktes Zuruecknehmen', async () => {
  const listId = newList('Transfer Undo');
  db.prepare('INSERT INTO shopping_items (list_id, name) VALUES (?, ?)').run(listId, 'Bleibt drin');

  const created = await call('POST', '/', {
    title: 'Ruecknahme',
    ingredients: [{ name: 'Zwiebel' }, { name: 'Knoblauch' }],
  });
  const r = await call('POST', `/${created.body.data.id}/to-shopping-list`, { listId });
  assert.equal(r.body.data.transferred, 2);
  assert.equal(r.body.data.added_ids.length, 2);

  const undo = await call('POST', '/shopping/items/undo-transfer', { ids: r.body.data.added_ids });
  assert.equal(undo.body.data.removed, 2);
  assert.deepEqual(shoppingItems(listId).map((i) => i.name), ['Bleibt drin']);

  // Ein Rezept ist eine Vorlage: nach der Ruecknahme laesst es sich erneut
  // uebertragen, weil am Rezept nichts markiert wird.
  const again = await call('POST', `/${created.body.data.id}/to-shopping-list`, { listId });
  assert.equal(again.body.data.transferred, 2);
});

test('undo-transfer: scheitert ein Artikel, bleibt die ganze Uebergabe stehen', async () => {
  const listId = newList('Halbe Ruecknahme');
  const created = await call('POST', '/', { title: 'Ganz oder gar nicht', ingredients: [{ name: 'Lauch' }, { name: 'Fenchel' }] });
  const { added_ids: ids } = (await call('POST', `/${created.body.data.id}/to-shopping-list`, { listId })).body.data;
  db.exec("CREATE TRIGGER undo_fails BEFORE DELETE ON shopping_items WHEN old.name = 'Fenchel' BEGIN SELECT RAISE(ABORT, 'x'); END");
  try {
    assert.equal((await call('POST', '/shopping/items/undo-transfer', { ids })).status, 500);
  } finally {
    db.exec('DROP TRIGGER undo_fails');
  }
  assert.deepEqual(shoppingItems(listId).map((/** @type {any} */ i) => i.name).sort(), ['Fenchel', 'Lauch']);
});

// --------------------------------------------------------------------------
// Recipe-Provider-Mirror: source-Feld, PUT/DELETE-Gate für gespiegelte Rezepte,
// GET /:id/provider-thumbnail. Läuft einmal je unterstütztem Provider (mealie,
// tandoor), um zu belegen, dass der generalisierte Code-Pfad nicht heimlich
// noch Mealie-spezifisch ist.
// --------------------------------------------------------------------------

// Ein Account je Provider reicht für alle Tests (base_url ist UNIQUE); jedes
// Rezept braucht nur eine eigene provider_recipe_id, um den Partial-Unique-Index
// (provider_account_id, provider_recipe_id) nicht zu verletzen.
const PROVIDER_ACCOUNTS = {
  mealie: {
    name: 'Testkonto',
    id: db.prepare(`
      INSERT INTO recipe_provider_accounts (name, base_url, api_token, provider, created_by) VALUES ('Testkonto', 'https://mealie.example.com', 'tok', 'mealie', ?)
    `).run(OWNER).lastInsertRowid,
  },
  tandoor: {
    name: 'Tandoor-Testkonto',
    id: db.prepare(`
      INSERT INTO recipe_provider_accounts (name, base_url, api_token, provider, created_by) VALUES ('Tandoor-Testkonto', 'https://tandoor.example.com', 'tok', 'tandoor', ?)
    `).run(OWNER).lastInsertRowid,
  },
};

function mirroredRecipe(title, providerRecipeId, provider = 'mealie') {
  const accountId = PROVIDER_ACCOUNTS[provider].id;
  const recipeId = db.prepare(`
    INSERT INTO recipes (title, created_by, provider_account_id, provider_recipe_id) VALUES (?, ?, ?, ?)
  `).run(title, OWNER, accountId, providerRecipeId).lastInsertRowid;
  return { accountId, recipeId, provider };
}

test.after(() => recipeProviders._setAdapterFactory(null));

test('GET /: die Gruppe einer Zutat kommt mit; ein eigenes Rezept nimmt sie nicht an (#2822)', async () => {
  const { recipeId } = mirroredRecipe('Apfelkuchen', 'mirror-groups');
  const add = db.prepare('INSERT INTO recipe_ingredients (recipe_id, name, group_title) VALUES (?, ?, ?)');
  for (const [name, title] of [['Mehl', 'Teig'], ['Wasser', null], ['Äpfel', 'Füllung']]) add.run(recipeId, name, title);
  const own = await call('POST', '/', { title: 'Eigenes', ingredients: [{ name: 'Mehl', group_title: 'Teig' }] });
  assert.equal(own.status, 201);
  const rows = (await call('GET', '/')).body.data;
  const groups = (/** @type {any} */ id) => rows.find((/** @type {any} */ x) => x.id === id).ingredients.map((/** @type {any} */ i) => i.group_title);
  assert.deepEqual(groups(recipeId), ['Teig', null, 'Füllung']);
  assert.deepEqual(groups(own.body.data.id), [null]);
});

test('GET /:id/provider-thumbnail: natives Rezept → 404', async () => {
  const native = await call('POST', '/', { title: 'Kein Provider' });
  const r = await call('GET', `/${native.body.data.id}/provider-thumbnail`);
  assert.equal(r.status, 404);
});

function registerMirrorTests(provider) {
  const { name: accountName, id: accountId } = PROVIDER_ACCOUNTS[provider];

  test(`GET /: native Rezept trägt source "native", gespiegeltes trägt "${provider}" + Account-Name`, async () => {
    const native = await call('POST', '/', { title: 'Eigenes Rezept' });
    const { recipeId } = mirroredRecipe(`${provider}-Rezept`, `mirror-source-test-${provider}`, provider);

    const r = await call('GET', '/');
    const nativeRow = r.body.data.find((x) => x.id === native.body.data.id);
    const mirroredRow = r.body.data.find((x) => x.id === recipeId);

    assert.equal(nativeRow.source, 'native');
    assert.equal(mirroredRow.source, provider);
    assert.equal(mirroredRow.provider_account_name, accountName);
  });

  test(`PUT /:id: gespiegeltes Rezept (${provider}) → 403, auch für den Nutzer, der den Account angelegt hat`, async () => {
    const { recipeId } = mirroredRecipe('Unveränderlich', `mirror-put-test-${provider}`, provider);
    // OWNER ist zugleich created_by dieses Mirror-Rezepts (via recipe_provider_accounts.created_by),
    // MEMBER2 ist es nicht - seit #1577 gibt es keinen Besitzer-Riegel mehr, also
    // muss das provider_account_id-Gate fuer beide allein greifen.
    const r = await call('PUT', `/${recipeId}`, { title: 'Gehackt' });
    assert.equal(r.status, 403);
    actor = { id: MEMBER2, role: 'member' };
    const r2 = await call('PUT', `/${recipeId}`, { title: 'Gehackt' });
    actor = { id: OWNER, role: 'member' };
    assert.equal(r2.status, 403);
    assert.match(r2.body.error, /Mirrored/);
    const row = db.prepare('SELECT title FROM recipes WHERE id = ?').get(recipeId);
    assert.equal(row.title, 'Unveränderlich');
  });

  test(`DELETE /:id: gespiegeltes Rezept (${provider}) → 403`, async () => {
    const { recipeId } = mirroredRecipe('Unlöschbar', `mirror-delete-test-${provider}`, provider);
    const r = await call('DELETE', `/${recipeId}`);
    assert.equal(r.status, 403);
    actor = { id: MEMBER2, role: 'member' };
    const r2 = await call('DELETE', `/${recipeId}`);
    actor = { id: OWNER, role: 'member' };
    assert.equal(r2.status, 403);
    assert.match(r2.body.error, /Mirrored/);
    assert.ok(db.prepare('SELECT id FROM recipes WHERE id = ?').get(recipeId));
  });

  test(`POST /:id/to-shopping-list: funktioniert unverändert für gespiegelte Rezepte (${provider})`, async () => {
    const listId = newList(`Transfer ${provider}`);
    const { recipeId } = mirroredRecipe(`${provider}-Transfer`, `mirror-shopping-test-${provider}`, provider);
    db.prepare(`INSERT INTO recipe_ingredients (recipe_id, name, quantity, category) VALUES (?, 'Reis', '1 kg', 'Sonstiges')`).run(recipeId);

    const r = await call('POST', `/${recipeId}/to-shopping-list`, { listId });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.transferred, 1);
    assert.equal(r.body.data.added_ids.length, 1);
  });

  test(`GET /:id/provider-thumbnail: gespiegelt (${provider}), aber provider_has_image=0 → 404, Adapter wird nicht aufgerufen`, async () => {
    const recipeId = db.prepare(`
      INSERT INTO recipes (title, created_by, provider_account_id, provider_recipe_id, provider_has_image) VALUES (?, ?, ?, ?, 0)
    `).run('Ohne Bild', OWNER, accountId, `thumb-none-${provider}`).lastInsertRowid;
    recipeProviders._setAdapterFactory(() => ({
      fetchThumbnail: async () => { throw new Error('sollte nicht aufgerufen werden'); },
    }));
    const r = await call('GET', `/${recipeId}/provider-thumbnail`);
    recipeProviders._setAdapterFactory(null);
    assert.equal(r.status, 404);
  });

  test(`GET /:id/provider-thumbnail: proxied Bytes und Content-Type vom Fake-Adapter (${provider})`, async () => {
    const recipeId = db.prepare(`
      INSERT INTO recipes (title, created_by, provider_account_id, provider_recipe_id, provider_slug, provider_has_image) VALUES (?, ?, ?, ?, ?, 1)
    `).run('Mit Bild', OWNER, accountId, `thumb-yes-${provider}`, `slug-yes-${provider}`).lastInsertRowid;

    const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    recipeProviders._setAdapterFactory(() => ({
      fetchThumbnail: async ({ id, slug }) => {
        assert.equal(id, `thumb-yes-${provider}`);
        assert.equal(slug, `slug-yes-${provider}`);
        return { buffer: png1x1, mime: 'image/png' };
      },
    }));

    const res = await fetch(`${baseUrl}/${recipeId}/provider-thumbnail`);
    recipeProviders._setAdapterFactory(null);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    // Ohne provider_updated_at keine Version, also kein Cache - wie vor #2048.
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.length, png1x1.length);
  });

  // #2048: 500 gespiegelte Rezepte waren bei jedem Oeffnen der Liste 500
  // Live-Abrufe beim Provider, alle `no-store`. Mit der Version aus der Zeile
  // darf der Browser das Bild behalten, und eine Nachfrage kostet den Provider
  // nichts.
  test(`GET /:id/provider-thumbnail: revalidierbar mit ?v=<provider_updated_at>, nie max-age, 304 ohne Provider-Abruf (${provider}, #2048)`, async () => {
    const updatedAt = '2026-10-01T08:15:30.123456';
    const recipeId = db.prepare(`
      INSERT INTO recipes (title, created_by, provider_account_id, provider_recipe_id, provider_slug, provider_has_image, provider_updated_at) VALUES (?, ?, ?, ?, ?, 1, ?)
    `).run('Versioniert', OWNER, accountId, `thumb-v-${provider}`, `slug-v-${provider}`, updatedAt).lastInsertRowid;
    const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    let upstream = 0;
    recipeProviders._setAdapterFactory(() => ({
      fetchThumbnail: async () => { upstream += 1; return { buffer: png1x1, mime: 'image/png' }; },
    }));
    try {
      // Die Liste nennt genau diesen Wert - die Oberflaeche baut daraus ?v=.
      const list = await call('GET', '/');
      assert.equal(list.body.data.find((x) => x.id === recipeId).provider_updated_at, updatedAt);

      const url = `${baseUrl}/${recipeId}/provider-thumbnail?v=${encodeURIComponent(updatedAt)}`;
      const first = await fetch(url);
      assert.equal(first.status, 200);
      // NIE max-age (Codex-Review zu #2067): ein Bild aus dem HTTP-Cache kaeme
      // nach dem Abmelden oder einem Kontowechsel ohne Auth- und Modul-Gate.
      // Jede Nutzung fragt nach, die Nachfrage ist das 304 unten.
      assert.equal(first.headers.get('cache-control'), 'private, no-cache');
      const etag = first.headers.get('etag');
      assert.match(etag ?? '', /^"[0-9a-f]{32}"$/);
      assert.equal(upstream, 1);

      const again = await fetch(url, { headers: { 'If-None-Match': etag } });
      assert.equal(again.status, 304);
      assert.equal(again.headers.get('cache-control'), 'private, no-cache');
      assert.equal(upstream, 1, 'die Nachfrage beantwortet die Route, ohne den Provider zu fragen');

      // Ohne oder mit alter Version: dieselbe Antwort.
      for (const stale of ['', '?v=2020-01-01']) {
        const r = await fetch(`${baseUrl}/${recipeId}/provider-thumbnail${stale}`);
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('cache-control'), 'private, no-cache');
        assert.equal(r.headers.get('etag'), etag);
      }

      // Neuer Sync, neue Version: das alte ETag passt nicht mehr.
      db.prepare('UPDATE recipes SET provider_updated_at = ? WHERE id = ?').run('2026-10-02T09:00:00', recipeId);
      const changed = await fetch(url, { headers: { 'If-None-Match': etag } });
      assert.equal(changed.status, 200);
      assert.notEqual(changed.headers.get('etag'), etag);
    } finally {
      recipeProviders._setAdapterFactory(null);
    }
  });

  test(`GET /:id/provider-thumbnail: Fehler bleiben no-store, auch mit passender Version (${provider}, #2048)`, async () => {
    const updatedAt = '2026-10-03T10:00:00';
    const recipeId = db.prepare(`
      INSERT INTO recipes (title, created_by, provider_account_id, provider_recipe_id, provider_has_image, provider_updated_at) VALUES (?, ?, ?, ?, 1, ?)
    `).run('Kaputt', OWNER, accountId, `thumb-err-${provider}`, updatedAt).lastInsertRowid;
    recipeProviders._setAdapterFactory(() => ({
      fetchThumbnail: async () => { throw new Error('upstream down'); },
    }));
    try {
      const r = await fetch(`${baseUrl}/${recipeId}/provider-thumbnail?v=${encodeURIComponent(updatedAt)}`);
      assert.equal(r.status, 502);
      assert.doesNotMatch(r.headers.get('cache-control') ?? '', /max-age|immutable/);
      // Express haengt an jede JSON-Antwort ein schwaches ETag; das Versions-
      // ETag der Route darf ein Fehler nie tragen.
      assert.doesNotMatch(r.headers.get('etag') ?? '', /^"[0-9a-f]{32}"$/);
    } finally {
      recipeProviders._setAdapterFactory(null);
    }
  });

  test(`GET /:id/provider-thumbnail: Bild seit letztem Sync beim Provider gelöscht (404 vom Adapter, ${provider}) → 404 statt 500`, async () => {
    const recipeId = db.prepare(`
      INSERT INTO recipes (title, created_by, provider_account_id, provider_recipe_id, provider_has_image) VALUES (?, ?, ?, ?, 1)
    `).run('Geloescht', OWNER, accountId, `thumb-gone-${provider}`).lastInsertRowid;
    recipeProviders._setAdapterFactory(() => ({
      fetchThumbnail: async () => { const err = new Error('Thumbnail request failed (404)'); err.status = 404; throw err; },
    }));
    const r = await call('GET', `/${recipeId}/provider-thumbnail`);
    recipeProviders._setAdapterFactory(null);
    assert.equal(r.status, 404);
  });

  test(`GET /:id/provider-thumbnail: nicht in der MIME-Allowlist (z. B. SVG, ${provider}) → 415`, async () => {
    const recipeId = db.prepare(`
      INSERT INTO recipes (title, created_by, provider_account_id, provider_recipe_id, provider_has_image) VALUES (?, ?, ?, ?, 1)
    `).run('SVG', OWNER, accountId, `thumb-svg-${provider}`).lastInsertRowid;
    recipeProviders._setAdapterFactory(() => ({
      fetchThumbnail: async () => ({ buffer: Buffer.from('<svg/>'), mime: 'image/svg+xml' }),
    }));
    const r = await call('GET', `/${recipeId}/provider-thumbnail`);
    recipeProviders._setAdapterFactory(null);
    assert.equal(r.status, 415);
  });
}

registerMirrorTests('mealie');
registerMirrorTests('tandoor');

test('GET /meals: eine Mahlzeit aus einem gespiegelten Rezept traegt recipe_image_version (#2048)', async () => {
  const updatedAt = '2026-10-04T12:00:00';
  const recipeId = db.prepare(`
    INSERT INTO recipes (title, created_by, provider_account_id, provider_recipe_id, provider_has_image, provider_updated_at) VALUES (?, ?, ?, ?, 1, ?)
  `).run('Im Planer', OWNER, PROVIDER_ACCOUNTS.mealie.id, 'planner-version', updatedAt).lastInsertRowid;
  const mealId = db.prepare(`
    INSERT INTO meals (date, meal_type, title, recipe_id, created_by) VALUES ('2026-10-05', 'dinner', 'Im Planer', ?, ?)
  `).run(recipeId, OWNER).lastInsertRowid;
  const r = await call('GET', '/meals?week=2026-10-05');
  assert.equal(r.status, 200);
  const meal = r.body.data.find((m) => m.id === mealId);
  assert.ok(meal, 'die Mahlzeit steht in der Woche');
  assert.equal(meal.recipe_has_image, 1);
  assert.equal(meal.recipe_image_version, updatedAt);
});

// --------------------------------------------------------------------------
// #750: Eine leere Auswahl ist eine Antwort, keine Lücke. Vorher machte die
// Normalisierung daraus stillschweigend alle vier Mahlzeiten - sichtbar erst,
// wenn der Nutzer das Rezept wieder zum Bearbeiten öffnete.
// --------------------------------------------------------------------------

test('POST /: eine leere meal_types-Liste bleibt leer (#750)', async () => {
  const r = await call('POST', '/', { title: 'Grundbrühe', meal_types: [] });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.data.meal_types, [], 'die Abwahl darf nicht in alle vier umschlagen');
  const row = db.prepare('SELECT meal_types FROM recipes WHERE id = ?').get(r.body.data.id);
  assert.equal(row.meal_types, '', 'in der Spalte steht der leere Wert, nicht die volle Liste');
});

test('PUT /:id: die leere Auswahl übersteht das erneute Öffnen (#750)', async () => {
  // Der gemeldete Ablauf: anlegen, alle Haken entfernen, speichern, wieder
  // öffnen. Genau hier standen vorher wieder alle vier Haken.
  const created = await call('POST', '/', { title: 'Fond', meal_types: ['dinner'] });
  const id = created.body.data.id;

  const cleared = await call('PUT', `/${id}`, { title: 'Fond', meal_types: [] });
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.body.data.meal_types, []);

  // Das Formular befüllt sich aus der Liste (ein GET /:id gibt es nicht), also
  // muss der leere Stand genau dort ankommen - das war die Stelle, an der
  // vorher wieder alle vier Haken standen.
  const list = await call('GET', '/');
  const reopened = list.body.data.find((x) => x.id === id);
  assert.deepEqual(reopened.meal_types, []);
});

test('PUT /:id: ein Teil-Update ohne meal_types lässt die Auswahl stehen (#750)', async () => {
  // Sonst nähme jeder Aufruf, der das Feld nicht mitschickt, die bewusst leere
  // Auswahl wieder mit - die Nachbar-Falle des eigentlichen Fehlers.
  const created = await call('POST', '/', { title: 'Sud', meal_types: [] });
  const id = created.body.data.id;

  const renamed = await call('PUT', `/${id}`, { title: 'Sud, verfeinert' });
  assert.equal(renamed.status, 200);
  assert.deepEqual(renamed.body.data.meal_types, []);

  const kept = db.prepare('SELECT title, meal_types FROM recipes WHERE id = ?').get(id);
  assert.equal(kept.title, 'Sud, verfeinert');
  assert.equal(kept.meal_types, '');
});

// --------------------------------------------------------
// Eigenes Rezeptbild (#1059, Schritt 2)
// --------------------------------------------------------

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

// Die gespiegelten Rezepte oben heissen auch "Mit Bild": der Listenfall sucht
// das eigene ueber seine id, nicht ueber den Titel.
let mitBildId = 0;

test('POST /recipes: ein eigenes Bild wird gespeichert, aber nie mitgeliefert', async () => {
  const r = await call('POST', '/', { title: 'Mit Bild', image_data: PNG_1X1 });
  assert.equal(r.status, 201);
  mitBildId = r.body.data.id;
  // DIE DATEN SELBST GEHEN NIE MIT: eine Data-URL von bis zu 5 MB in jeder
  // Listenzeile waere ein Vielfaches der Antwort, fuer eine 32px-Vorschau.
  assert.equal(r.body.data.image_data, undefined, 'image_data darf nicht in der Antwort stehen');
  assert.equal(r.body.data.has_own_image, true, 'das Flag sagt, dass es eins gibt');
});

test('GET /recipes: die Liste traegt das Flag, nicht das Bild', async () => {
  const r = await call('GET', '/');
  const mitBild = r.body.data.find((x) => x.id === mitBildId);
  assert.ok(mitBild, 'das Rezept muss in der Liste stehen');
  assert.equal(mitBild.image_data, undefined);
  assert.equal(mitBild.has_own_image, true);
});

test('GET /recipes/:id/image liefert das Bild als Datei', async () => {
  const created = await call('POST', '/', { title: 'Bildabruf', image_data: PNG_1X1 });
  const res = await fetch(`${baseUrl}/${created.body.data.id}/image`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  // Das Bild steht im Browser-Cache sonst bis zu einer Stunde - auch nach dem Abmelden.
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const buf = Buffer.from(await res.arrayBuffer());
  assert.ok(buf.length > 0, 'die Datei darf nicht leer sein');
});

test('GET /recipes/:id/image: ohne Bild 404', async () => {
  const ohne = await call('POST', '/', { title: 'Ohne Bild' });
  assert.equal(ohne.body.data.has_own_image, false);
  const res = await fetch(`${baseUrl}/${ohne.body.data.id}/image`);
  assert.equal(res.status, 404);
});

test('PUT /recipes: ohne das Feld bleibt das Bild stehen, null loescht es', async () => {
  // Der wichtigere Fall ist der erste: ein Speichern, das nur den Titel aendert,
  // darf das Bild nicht stillschweigend abraeumen - und es auch nicht erneut
  // hochladen muessen.
  const created = await call('POST', '/', { title: 'Bleibt', image_data: PNG_1X1 });
  const id = created.body.data.id;

  const ohneFeld = await call('PUT', `/${id}`, { title: 'Bleibt, neuer Titel' });
  assert.equal(ohneFeld.body.data.has_own_image, true, 'ohne Feld unveraendert');

  const geloescht = await call('PUT', `/${id}`, { title: 'Bleibt', image_data: null });
  assert.equal(geloescht.body.data.has_own_image, false, 'null loescht');
  assert.equal((await fetch(`${baseUrl}/${id}/image`)).status, 404);
});

test('POST /recipes: ein Bild, dessen Inhalt nicht zum Typ passt -> 400', async () => {
  // Der Praefix kommt aus dem Browser des Absenders (#937); geprueft wird der
  // Inhalt. Hier steht ein PNG-Rumpf unter einer JPEG-Deklaration.
  const gelogen = PNG_1X1.replace('image/png', 'image/jpeg');
  const r = await call('POST', '/', { title: 'Gelogen', image_data: gelogen });
  assert.equal(r.status, 400);
});

// --------------------------------------------------------------------------
// Ohne Body (#2197): Express 5 laesst `req.body` undefined, wenn eine Anfrage
// keinen JSON-Body traegt. Jede Schreibroute las daraus unbesehen und
// antwortete mit 500 "Internal error" statt mit ihrer eigenen Validierung.
// --------------------------------------------------------------------------
test('POST /: ohne Body → 400 mit der Titel-Meldung, nicht 500 (#2197)', async () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM recipes').get().n;
  const r = await call('POST', '/');
  assert.equal(r.status, 400, JSON.stringify(r.body));
  // The request check names the missing body since #2810 (was: "title is required.").
  assert.deepEqual(r.body.fields, [{ path: 'body', rule: 'required' }]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM recipes').get().n, before);
});

test('PUT /:id: ohne Body → 400, das Rezept bleibt unveraendert (#2197)', async () => {
  const created = await call('POST', '/', { title: 'OhneBody', ingredients: [{ name: 'Bleibt' }] });
  const id = created.body.data.id;
  const r = await call('PUT', `/${id}`);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.deepEqual(r.body.fields, [{ path: 'body', rule: 'required' }]);
  assert.deepEqual(ingredientRows(id).map((x) => x.name), ['Bleibt']);
});

test('POST /:id/to-shopping-list und PUT /:id/ingredient-match: ohne Body → 400 (#2197)', async () => {
  const created = await call('POST', '/', { title: 'OhneBodyZiel', ingredients: [{ name: 'Mehl' }] });
  const id = created.body.data.id;
  const transfer = await call('POST', `/${id}/to-shopping-list`);
  assert.equal(transfer.status, 400, JSON.stringify(transfer.body));
  const match = await call('PUT', `/${id}/ingredient-match`);
  assert.equal(match.status, 400, JSON.stringify(match.body));
});

test('POST / und PUT /:id: Zutaten, die keine Liste sind → 400, nichts geschrieben (#2197)', async () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM recipes').get().n;
  const post = await call('POST', '/', { title: 'Zutatenobjekt', ingredients: { name: 'Mehl' } });
  assert.equal(post.status, 400, JSON.stringify(post.body));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM recipes').get().n, before);

  const created = await call('POST', '/', { title: 'ZutatenBleiben', ingredients: [{ name: 'Salz' }] });
  const id = created.body.data.id;
  const put = await call('PUT', `/${id}`, { title: 'ZutatenBleiben', ingredients: { name: 'Mehl' } });
  assert.equal(put.status, 400, JSON.stringify(put.body));
  assert.deepEqual(ingredientRows(id).map((x) => x.name), ['Salz']);

  // An entry that is not an object was skipped silently; since #2810 it is a 400.
  const nullItem = await call('POST', '/', { title: 'NullZutat', ingredients: [null, { name: 'Zucker' }] });
  assert.equal(nullItem.status, 400, JSON.stringify(nullItem.body));
  assert.deepEqual(nullItem.body.fields, [{ path: 'body/ingredients/0', rule: 'type' }]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM recipes WHERE title = 'NullZutat'").get().n, 0);
});

// --------------------------------------------------------------------------
// Ueber die MCP-Bruecke (#2197): `call_api_operation` geht per Loopback an
// genau diesen Router. Ein Assistent, der die Rezeptfelder neben
// `operation_key` statt in `payload` legt, schickte einen POST ohne Body und
// bekam "Internal error". Termine, Einkauf und Aufgaben haben eigene
// MCP-Werkzeuge mit flachen Argumenten, Rezepte nur die Bruecke - deshalb traf
// es nur sie.
// --------------------------------------------------------------------------
test('MCP call_api_operation post_recipes: Felder neben payload → klare Meldung, kein Request (#2197)', async () => {
  const { callTool } = await import('../server/mcp/tools.js');
  const previous = process.env.MCP_INTERNAL_BASE_URL;
  process.env.MCP_INTERNAL_BASE_URL = baseUrl;
  actor = { id: ADMIN, role: 'admin' };
  const ctx = { actor: { kind: 'session', userId: ADMIN, role: 'admin' }, requestHeaders: {} };
  try {
    const before = db.prepare('SELECT COUNT(*) AS n FROM recipes').get().n;
    await assert.rejects(
      callTool(ctx, 'call_api_operation', { operation_key: 'post_recipes', title: 'error-probe' }),
      (err) => {
        assert.doesNotMatch(err.message, /Internal error/);
        assert.match(err.message, /payload/);
        assert.match(err.message, /title/);
        return true;
      },
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM recipes').get().n, before, 'kein Rezept ohne payload');

    // Ganz ohne payload: die Anfragepruefung der Route antwortet (#2810).
    await assert.rejects(
      callTool(ctx, 'call_api_operation', { operation_key: 'post_recipes' }),
      (err) => {
        assert.doesNotMatch(err.message, /Internal error/);
        assert.match(err.message, /does not match the documented schema/);
        return true;
      },
    );

    const created = await callTool(ctx, 'call_api_operation', {
      operation_key: 'post_recipes',
      payload: { title: 'error-probe', ingredients: [{ name: 'Mehl' }] },
    });
    assert.equal(created.data.title, 'error-probe');
    assert.deepEqual(ingredientRows(created.data.id).map((x) => x.name), ['Mehl']);
  } finally {
    actor = { id: OWNER, role: 'member' };
    if (previous === undefined) delete process.env.MCP_INTERNAL_BASE_URL;
    else process.env.MCP_INTERNAL_BASE_URL = previous;
  }
});

// --------------------------------------------------------------------------
// Portionen (R24, E12): Migration 270, Routen, umgerechnete Uebergabe
// --------------------------------------------------------------------------
test('Migration 270: eine frische Datenbank traegt recipes.servings, NULL als Standard, CHECK 1-99', () => {
  const col = db.prepare('PRAGMA table_info(recipes)').all().find((c) => c.name === 'servings');
  assert.ok(col, 'Spalte servings vorhanden');
  assert.equal(col.dflt_value, null);
  assert.equal(col.notnull, 0);
  const id = db.prepare("INSERT INTO recipes (title, created_by) VALUES ('Frisch', ?)").run(OWNER).lastInsertRowid;
  assert.equal(db.prepare('SELECT servings FROM recipes WHERE id = ?').get(id).servings, null);
  assert.throws(() => db.prepare('UPDATE recipes SET servings = 0 WHERE id = ?').run(id), /CHECK/);
  assert.throws(() => db.prepare('UPDATE recipes SET servings = 100 WHERE id = ?').run(id), /CHECK/);
});

test('Migration 270: eine Bestandsdatenbank mit altem Schema behaelt ihre Rezepte, servings faellt auf NULL', async () => {
  const { default: Database } = await import('better-sqlite3-multiple-ciphers');
  const old = new Database(':memory:');
  // Das Schema der Rezepte vor 270 (Migration 13 + meal_types + Bild).
  old.exec(`
    CREATE TABLE recipes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, notes TEXT, recipe_url TEXT,
      created_by INTEGER NOT NULL, meal_types TEXT NOT NULL DEFAULT 'breakfast,lunch,dinner,snack',
      image_data TEXT, created_at TEXT, updated_at TEXT
    );
    CREATE TABLE recipe_ingredients (id INTEGER PRIMARY KEY AUTOINCREMENT, recipe_id INTEGER NOT NULL, name TEXT NOT NULL, quantity TEXT, category TEXT);
    INSERT INTO recipes (title, notes, created_by, meal_types) VALUES ('Alt-Curry', 'scharf', 1, 'dinner');
    INSERT INTO recipe_ingredients (recipe_id, name, quantity, category) VALUES (1, 'Reis', '300 g', 'Sonstiges');
  `);
  const migration = dbmod.MIGRATIONS.find((m) => m.version === 270);
  assert.ok(migration, 'Migration 270 vorhanden');
  migration.up(old);
  migration.up(old); // ein zweiter Lauf (gedriftete Datenbank) scheitert nicht
  assert.deepEqual(
    { ...old.prepare('SELECT title, notes, meal_types, servings FROM recipes WHERE id = 1').get() },
    { title: 'Alt-Curry', notes: 'scharf', meal_types: 'dinner', servings: null },
  );
  assert.equal(old.prepare('SELECT quantity FROM recipe_ingredients WHERE recipe_id = 1').get().quantity, '300 g');
  old.prepare('UPDATE recipes SET servings = 4 WHERE id = 1').run();
  assert.equal(old.prepare('SELECT servings FROM recipes WHERE id = 1').get().servings, 4);
  old.close();
});

test('POST/PUT /: servings wird gespeichert, ein Teil-Update laesst es stehen, null loescht es', async () => {
  const created = await call('POST', '/', { title: 'Portionen-Rezept', servings: 4, ingredients: [{ name: 'Mehl', quantity: '200 g' }] });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.servings, 4);
  const id = created.body.data.id;
  const kept = await call('PUT', `/${id}`, { title: 'Portionen-Rezept', ingredients: [{ name: 'Mehl', quantity: '200 g' }] });
  assert.equal(kept.status, 200);
  assert.equal(db.prepare('SELECT servings FROM recipes WHERE id = ?').get(id).servings, 4);
  await call('PUT', `/${id}`, { title: 'Portionen-Rezept', servings: 6 });
  assert.equal(db.prepare('SELECT servings FROM recipes WHERE id = ?').get(id).servings, 6);
  await call('PUT', `/${id}`, { title: 'Portionen-Rezept', servings: null });
  assert.equal(db.prepare('SELECT servings FROM recipes WHERE id = ?').get(id).servings, null);
  const list = await call('GET', '/');
  assert.ok(list.body.data.some((r) => r.id === id && r.servings === null));
});

test('POST/PUT /: servings ausserhalb 1-99 oder keine ganze Zahl -> 400, nichts geschrieben', async () => {
  for (const servings of [0, 100, 2.5, 'vier', -1]) {
    const r = await call('POST', '/', { title: `Falsch ${servings}`, servings });
    assert.equal(r.status, 400, `servings ${servings}`);
    // The request check answers since #2810 (was: "Servings must be a whole number from 1 to 99.").
    assert.equal(r.body.fields[0].path, 'body/servings', JSON.stringify(r.body));
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM recipes WHERE title LIKE 'Falsch %'").get().n, 0);
});

/** Die Zeilen-IDs der Zutaten, wie GET /recipes sie liefert (`id` je Zutat). */
function ingredientIds(recipeId) {
  return db.prepare('SELECT id FROM recipe_ingredients WHERE recipe_id = ? ORDER BY id ASC').all(recipeId).map((r) => r.id);
}

test('POST /:id/to-shopping-list: quantities ersetzt die Mengen fuer diese Uebergabe, Namen bleiben', async () => {
  const listId = newList('Portionen-Liste');
  const created = await call('POST', '/', {
    title: 'Skaliert', servings: 2,
    ingredients: [{ name: 'Nudeln', quantity: '250 g', category: 'Backen' }, { name: 'Salz' }],
  });
  const id = created.body.data.id;
  assert.deepEqual(created.body.data.ingredients.map((i) => i.id), ingredientIds(id), 'die API liefert die Zeilen-ID je Zutat');
  const r = await call('POST', `/${id}/to-shopping-list`, { listId, quantities: ['500 g', null], ingredientIds: ingredientIds(id) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const items = shoppingItems(listId);
  assert.deepEqual(items.map((i) => [i.name, i.quantity, i.category]), [['Nudeln', '500 g', 'Backen'], ['Salz', null, 'Sonstiges']]);
  // Das Rezept selbst bleibt unveraendert.
  assert.deepEqual(ingredientRows(id).map((x) => x.quantity), ['250 g', null]);
});

test('POST /:id/to-shopping-list: quantities in falscher Form, ohne oder mit kaputten ingredientIds -> 400, nichts uebernommen', async () => {
  const listId = newList('Portionen-Falsch');
  const created = await call('POST', '/', { title: 'Skaliert-Falsch', ingredients: [{ name: 'Mehl', quantity: '1 kg' }] });
  const id = created.body.data.id;
  const ids = ingredientIds(id);
  for (const body of [
    { quantities: 'x', ingredientIds: ids },
    { quantities: [42], ingredientIds: ids },
    { quantities: ['2 kg'] },
    { quantities: ['2 kg'], ingredientIds: 'x' },
    { quantities: ['2 kg'], ingredientIds: ['1'] },
    { quantities: ['2 kg'], ingredientIds: [...ids, ids[0] + 1] },
  ]) {
    const r = await call('POST', `/${id}/to-shopping-list`, { listId, ...body });
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  assert.equal(shoppingItems(listId).length, 0);
});

// Codex an #2364 (P2): die Mengen lagen positionsweise auf den Zutaten des
// Servers. Aenderte jemand das Rezept zwischen Laden und Uebernahme (oder ein
// Abgleich die Reihenfolge), landeten sie still bei den falschen Zutaten.
test('POST /:id/to-shopping-list: hat sich das Rezept seit dem Laden geaendert, antwortet die Uebergabe 409 und nennt den neuen Stand', async () => {
  const listId = newList('Portionen-Geaendert');
  const created = await call('POST', '/', {
    title: 'Geaendert', servings: 2,
    ingredients: [{ name: 'Nudeln', quantity: '250 g' }, { name: 'Salz', quantity: '1 TL' }],
  });
  const id = created.body.data.id;
  const loaded = ingredientIds(id);
  // Inzwischen dreht jemand die Reihenfolge um - gleiche Laenge, gleiche Namen.
  const edited = await call('PUT', `/${id}`, {
    title: 'Geaendert', servings: 2,
    ingredients: [{ name: 'Salz', quantity: '1 TL' }, { name: 'Nudeln', quantity: '250 g' }],
  });
  assert.equal(edited.status, 200);
  const r = await call('POST', `/${id}/to-shopping-list`, { listId, quantities: ['500 g', '2 TL'], ingredientIds: loaded });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.reason, 'recipes_ingredients_changed');
  assert.deepEqual(r.body.recipe.ingredients.map((i) => [i.id, i.name]), ingredientIds(id).map((rid, i) => [rid, ['Salz', 'Nudeln'][i]]),
    'die Antwort traegt das Rezept, wie es jetzt ist');
  assert.equal(shoppingItems(listId).length, 0, 'nichts uebernommen, statt Mengen falsch zuzuordnen');
  const fewer = await call('PUT', `/${id}`, { title: 'Geaendert', ingredients: [] });
  assert.equal(fewer.status, 200);
  const none = await call('POST', `/${id}/to-shopping-list`, { listId, quantities: ['500 g', '2 TL'], ingredientIds: loaded });
  assert.equal(none.status, 409, 'auch ohne Zutaten: die geladenen gibt es nicht mehr');
  const plain = await call('POST', `/${id}/to-shopping-list`, { listId });
  assert.equal(plain.status, 200, 'ohne quantities unveraendert');
});
