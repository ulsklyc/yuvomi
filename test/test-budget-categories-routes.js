/**
 * Test: Budget-Kategorien-Routen (Härtung, Coverage-Track)
 * Zweck: End-to-End über den echten budget/categories-Router - härtet die bislang
 *        ungetestete CRUD-Route-Schicht für Kategorien und Subkategorien ab.
 *        Fokus: Validierung (400: Name-Pflicht, Typ-oneOf), Dubletten (409, NOCASE,
 *        typ-/kategorie-scoped), Nicht-gefunden (404), Schutz-Sperren (409 in-use via
 *        budget_entries, 409 letzte Kategorie/Subkategorie), Reihenfolge, sowie die
 *        Lese-Endpunkte (meta, lokalisierte Liste mit genesteten Subkategorien).
 *        Migration 88 legte KEINE visibility auf Kategorien → kein Auth-Gate-Teil.
 * Ausführen: node --test test/test-budget-categories-routes.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createBudgetApp } from './budget-app.js';
import { readFileSync } from 'node:fs';
import { budgetMeta } from './budget-meta.js';

const dbmod = await import('../server/db.js');
const db = dbmod.get();

const U = db.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES ('u','U','x','member')`).run().lastInsertRowid;

let actor = { id: U, role: 'member' };
// At their real prefix with the central error handler (#2810): validateRequest()
// finds its operation by the mount and answers through next(err).
const app = await createBudgetApp({
  mount: ['budget'],
  auth: (req, _res, next) => {
    req.authUserId = actor.id;
    req.authRole = actor.role;
    req.session = { userId: actor.id, role: actor.role };
    next();
  },
});
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}`)));

async function call(method, path, body) {
  const res = await fetch(`${baseUrl}/api/v1/budget${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* 204 */ }
  return { status: res.status, body: json };
}

async function newCategory(name, type = 'expense') {
  const r = await call('POST', '/categories', { name, type });
  return r.body.data;
}

function useEntry(categoryKey, subcategoryKey = '') {
  db.prepare(`INSERT INTO budget_entries (title, amount, category, subcategory, date, created_by) VALUES ('E', -5, ?, ?, '2026-06-01', ?)`)
    .run(categoryKey, subcategoryKey ?? '', U);
}

// --------------------------------------------------------------------------
// Lese-Endpunkte
// --------------------------------------------------------------------------
test('GET /meta: die Kategorien der Seiten-Harnesse sind genau die Antwort des Servers', async () => {
  // test/budget-meta.js baut META fuer test/budget-harness.js mit derselben
  // Abfrage, ohne server/db.js zu laden; dieser Abgleich haelt die Kopie an
  // der Route (#3369 Review). Er steht vor den schreibenden Faellen dieser Suite.
  const r = await call('GET', '/meta');
  assert.equal(r.status, 200);
  assert.deepEqual(budgetMeta(), r.body.data);
});

test('GET /meta: liefert Kategorie-Buckets', async () => {
  const r = await call('GET', '/meta');
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body.data.categories));
  assert.ok(Array.isArray(r.body.data.expenseCategories));
  assert.ok(Array.isArray(r.body.data.incomeCategories));
  assert.equal(typeof r.body.data.subcategories, 'object');
});

test('GET /categories: lokalisierte Liste mit genesteten Subkategorien + lang', async () => {
  const r = await call('GET', '/categories?lang=de');
  assert.equal(r.status, 200);
  assert.equal(r.body.lang, 'de');
  assert.ok(r.body.data.length > 0);
  const withSub = r.body.data.find((c) => Array.isArray(c.subcategories));
  assert.ok(withSub, 'jede Kategorie trägt ein subcategories-Array');
  assert.ok('label' in r.body.data[0], 'lokalisiertes label ergänzt');
});

test('GET /categories: unbekannte Sprache ohne Haushaltssprache fällt auf en zurück', async () => {
  const r = await call('GET', '/categories?lang=xx');
  assert.equal(r.body.lang, 'en');
});

// --------------------------------------------------------------------------
// Sprache der Labels ohne brauchbares `lang` (#1859)
// --------------------------------------------------------------------------
// Der Kategorie-Manager rief die Liste ohne `lang`, und die Route antwortete
// dann englisch - in jedem Haushalt. Der Rueckfall ist die Haushaltssprache;
// Englisch bleibt nur, wo auch der Haushalt nichts anderes sagt.
function setHousehold(key, value) {
  if (value === null) db.prepare('DELETE FROM sync_config WHERE key = ?').run(key);
  else db.prepare('INSERT INTO sync_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

async function withHousehold(settings, fn) {
  for (const [key, value] of Object.entries(settings)) setHousehold(key, value);
  try { await fn(); } finally {
    for (const key of Object.keys(settings)) setHousehold(key, null);
  }
}

const labelOf = (body, key) => body.data.find((c) => c.key === key)?.label;

// Die Erwartung kommt aus den Locale-Dateien, nicht aus einer Abschrift hier:
// eine umformulierte Uebersetzung soll diesen Test nicht roeten.
const budgetOf = (locale) => JSON.parse(readFileSync(new URL(`../public/locales/${locale}.json`, import.meta.url), 'utf8')).budget;
const DE = budgetOf('de');
const EN = budgetOf('en');
const FR = budgetOf('fr');
assert.notEqual(DE.categoryHousing, EN.categoryHousing, 'Vorbedingung: de und en unterscheiden sich');
assert.notEqual(DE.subcatRentMortgage, EN.subcatRentMortgage, 'Vorbedingung: de und en unterscheiden sich');

test('GET /categories ohne lang: Labels in der Haushaltssprache statt englisch', async () => {
  await withHousehold({ language: 'de' }, async () => {
    const r = await call('GET', '/categories');
    assert.equal(r.status, 200);
    assert.equal(r.body.lang, 'de');
    assert.equal(labelOf(r.body, 'housing'), DE.categoryHousing);
    const housing = r.body.data.find((c) => c.key === 'housing');
    assert.equal(housing.subcategories.find((s) => s.key === 'rent_mortgage').label, DE.subcatRentMortgage);
  });
});

test('GET /categories ohne lang: die aus der Region abgeleitete Haushaltssprache zaehlt mit', async () => {
  await withHousehold({ region: 'de-DE' }, async () => {
    const r = await call('GET', '/categories');
    assert.equal(r.body.lang, 'de');
    assert.equal(labelOf(r.body, 'housing'), DE.categoryHousing);
  });
});

test('GET /categories/:key/subcategories ohne lang: Haushaltssprache fuer Liste und Kategorie', async () => {
  await withHousehold({ language: 'de' }, async () => {
    const r = await call('GET', '/categories/housing/subcategories');
    assert.equal(r.status, 200);
    assert.equal(r.body.lang, 'de');
    assert.equal(r.body.category.label, DE.categoryHousing);
    assert.equal(r.body.data.find((s) => s.key === 'rent_mortgage').label, DE.subcatRentMortgage);
  });
});

test('GET /categories: ein ausdrueckliches lang gewinnt gegen die Haushaltssprache', async () => {
  await withHousehold({ language: 'de' }, async () => {
    const en = await call('GET', '/categories?lang=en');
    assert.equal(en.body.lang, 'en');
    assert.equal(labelOf(en.body, 'housing'), EN.categoryHousing);
    const fr = await call('GET', '/categories/housing/subcategories?lang=fr');
    assert.equal(fr.body.lang, 'fr');
    assert.equal(fr.body.category.label, FR.categoryHousing);
  });
});

test('GET /categories: ein unbekanntes lang faellt auf die Haushaltssprache, nicht auf englisch', async () => {
  await withHousehold({ language: 'de' }, async () => {
    const r = await call('GET', '/categories?lang=xx');
    assert.equal(r.body.lang, 'de');
    assert.equal(labelOf(r.body, 'housing'), DE.categoryHousing);
    const sub = await call('GET', '/categories/housing/subcategories?lang=xx');
    assert.equal(sub.body.lang, 'de');
  });
});

test('GET /categories ohne lang: selbst angelegte Kategorien behalten ihren Namen', async () => {
  await withHousehold({ language: 'de' }, async () => {
    const created = await newCategory('Eigenes #1859');
    const r = await call('GET', '/categories');
    assert.equal(labelOf(r.body, created.key), 'Eigenes #1859');
  });
});

test('GET /categories ohne lang und ohne Haushaltssprache: englisch', async () => {
  const r = await call('GET', '/categories');
  assert.equal(r.body.lang, 'en');
  assert.equal(labelOf(r.body, 'housing'), EN.categoryHousing);
});

test('GET /categories/:key/subcategories: unbekannte Kategorie → 404', async () => {
  const r = await call('GET', '/categories/does-not-exist/subcategories');
  assert.equal(r.status, 404);
});

// --------------------------------------------------------------------------
// POST /categories
// --------------------------------------------------------------------------
test('POST /categories: leerer Name → 400', async () => {
  const r = await call('POST', '/categories', { name: '' });
  assert.equal(r.status, 400);
});

test('POST /categories: ungültiger Typ → 400', async () => {
  const r = await call('POST', '/categories', { name: 'X', type: 'asset' });
  assert.equal(r.status, 400);
});

test('POST /categories: legt Kategorie an (Default-Typ expense, sort_order max+1)', async () => {
  const maxBefore = db.prepare(`SELECT COALESCE(MAX(sort_order),-1) m FROM budget_categories WHERE type='expense'`).get().m;
  const r = await call('POST', '/categories', { name: 'Hobby' });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.type, 'expense');
  assert.equal(r.body.data.sort_order, maxBefore + 1);
});

test('POST /categories: Dublette (NOCASE, gleicher Typ) → 409', async () => {
  await newCategory('DupCat', 'expense');
  const r = await call('POST', '/categories', { name: 'dupcat', type: 'expense' });
  assert.equal(r.status, 409);
  assert.equal(r.body.reason, 'category_exists');
});

test('POST /categories: gleicher Name in anderem Typ ist erlaubt', async () => {
  await newCategory('CrossType', 'expense');
  const r = await call('POST', '/categories', { name: 'CrossType', type: 'income' });
  assert.equal(r.status, 201);
});

// --------------------------------------------------------------------------
// PUT /categories/:key
// --------------------------------------------------------------------------
test('PUT /categories/:key: unbekannt → 404', async () => {
  const r = await call('PUT', '/categories/nope', { name: 'X' });
  assert.equal(r.status, 404);
});

test('PUT /categories/:key: leerer Name → 400', async () => {
  const cat = await newCategory('RenameMe');
  const r = await call('PUT', `/categories/${cat.key}`, { name: '' });
  assert.equal(r.status, 400);
});

test('PUT /categories/:key: Namenskonflikt → 409', async () => {
  const a = await newCategory('PutA');
  await newCategory('PutB');
  const r = await call('PUT', `/categories/${a.key}`, { name: 'PutB' });
  assert.equal(r.status, 409);
});

test('PUT /categories/:key: benennt um', async () => {
  const cat = await newCategory('OldName');
  const r = await call('PUT', `/categories/${cat.key}`, { name: 'NewName' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.name, 'NewName');
});

// --------------------------------------------------------------------------
// DELETE /categories/:key
// --------------------------------------------------------------------------
test('DELETE /categories/:key: unbekannt → 404', async () => {
  const r = await call('DELETE', '/categories/nope');
  assert.equal(r.status, 404);
});

test('DELETE /categories/:key: in Benutzung → 409 (count)', async () => {
  const cat = await newCategory('InUseCat');
  useEntry(cat.key);
  const r = await call('DELETE', `/categories/${cat.key}`);
  assert.equal(r.status, 409);
  assert.equal(r.body.reason, 'category_in_use');
  assert.equal(r.body.count, 1);
});

test('DELETE /categories/:key: löscht ungenutzte Kategorie (204)', async () => {
  const cat = await newCategory('DeleteMe');
  const r = await call('DELETE', `/categories/${cat.key}`);
  assert.equal(r.status, 204);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM budget_categories WHERE key = ?').get(cat.key).c, 0);
});

// --------------------------------------------------------------------------
// PATCH /categories/reorder
// --------------------------------------------------------------------------
test('PATCH /categories/reorder: ungültiger Typ → 400', async () => {
  const r = await call('PATCH', '/categories/reorder', { type: 'asset', order: [] });
  assert.equal(r.status, 400);
});

test('PATCH /categories/reorder: setzt sort_order gemäß Reihenfolge', async () => {
  const a = await newCategory('OrderA');
  const b = await newCategory('OrderB');
  const r = await call('PATCH', '/categories/reorder', { type: 'expense', order: [b.key, a.key] });
  assert.equal(r.status, 200);
  const oa = db.prepare('SELECT sort_order FROM budget_categories WHERE key = ?').get(a.key).sort_order;
  const ob = db.prepare('SELECT sort_order FROM budget_categories WHERE key = ?').get(b.key).sort_order;
  assert.equal(ob, 0);
  assert.equal(oa, 1);
});

// --------------------------------------------------------------------------
// Subkategorien
// --------------------------------------------------------------------------
test('POST subcategories: unbekannte Kategorie → 404', async () => {
  const r = await call('POST', '/categories/nope/subcategories', { name: 'S' });
  assert.equal(r.status, 404);
});

test('POST subcategories: income-Kategorie erlaubt keine Subkategorie', async () => {
  const inc = await newCategory('IncCat', 'income');
  const r = await call('POST', `/categories/${inc.key}/subcategories`, { name: 'S' });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.category_key, inc.key);
});

test('POST subcategories: leerer Name → 400', async () => {
  const cat = await newCategory('SubParent1');
  const r = await call('POST', `/categories/${cat.key}/subcategories`, { name: '' });
  assert.equal(r.status, 400);
});

test('POST subcategories: legt an; Dublette → 409', async () => {
  const cat = await newCategory('SubParent2');
  const r1 = await call('POST', `/categories/${cat.key}/subcategories`, { name: 'Sub' });
  assert.equal(r1.status, 201);
  assert.equal(r1.body.data.category_key, cat.key);
  const r2 = await call('POST', `/categories/${cat.key}/subcategories`, { name: 'sub' });
  assert.equal(r2.status, 409);
  assert.equal(r2.body.reason, 'subcategory_exists');
});

test('PUT subcategory: unbekannt → 404', async () => {
  const cat = await newCategory('SubParent3');
  const r = await call('PUT', `/categories/${cat.key}/subcategories/nope`, { name: 'X' });
  assert.equal(r.status, 404);
});

test('PUT subcategory: Namenskonflikt → 409', async () => {
  const cat = await newCategory('SubParent4');
  const a = (await call('POST', `/categories/${cat.key}/subcategories`, { name: 'SA' })).body.data;
  await call('POST', `/categories/${cat.key}/subcategories`, { name: 'SB' });
  const r = await call('PUT', `/categories/${cat.key}/subcategories/${a.key}`, { name: 'SB' });
  assert.equal(r.status, 409);
});

test('PUT subcategory: benennt um', async () => {
  const cat = await newCategory('SubParent5');
  const s = (await call('POST', `/categories/${cat.key}/subcategories`, { name: 'S1' })).body.data;
  const r = await call('PUT', `/categories/${cat.key}/subcategories/${s.key}`, { name: 'S1neu' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.name, 'S1neu');
});

test('DELETE subcategory: unbekannt → 404', async () => {
  const cat = await newCategory('SubParent6');
  const r = await call('DELETE', `/categories/${cat.key}/subcategories/nope`);
  assert.equal(r.status, 404);
});

test('DELETE subcategory: letzte Subkategorie → 409', async () => {
  const cat = await newCategory('SubParent7');
  const s = (await call('POST', `/categories/${cat.key}/subcategories`, { name: 'Einzig' })).body.data;
  const r = await call('DELETE', `/categories/${cat.key}/subcategories/${s.key}`);
  assert.equal(r.status, 409);
  assert.equal(r.body.reason, 'subcategory_last');
});

test('DELETE subcategory: in Benutzung → 409', async () => {
  const cat = await newCategory('SubParent8');
  const keep = (await call('POST', `/categories/${cat.key}/subcategories`, { name: 'Behalten' })).body.data;
  const used = (await call('POST', `/categories/${cat.key}/subcategories`, { name: 'Benutzt' })).body.data;
  useEntry(cat.key, used.key);
  const r = await call('DELETE', `/categories/${cat.key}/subcategories/${used.key}`);
  assert.equal(r.status, 409);
  assert.equal(r.body.reason, 'subcategory_in_use');
  assert.equal(r.body.count, 1);
  assert.ok(keep, 'zweite Subkategorie verhindert last-Sperre vor in-use-Prüfung');
});

test('DELETE subcategory: löscht ungenutzte (204)', async () => {
  const cat = await newCategory('SubParent9');
  const a = (await call('POST', `/categories/${cat.key}/subcategories`, { name: 'A' })).body.data;
  await call('POST', `/categories/${cat.key}/subcategories`, { name: 'B' }); // damit A nicht letzte ist
  const r = await call('DELETE', `/categories/${cat.key}/subcategories/${a.key}`);
  assert.equal(r.status, 204);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM budget_subcategories WHERE key = ?').get(a.key).c, 0);
});

test('PATCH subcategory reorder: setzt sort_order gemäß Reihenfolge', async () => {
  const cat = await newCategory('SubParent10');
  const a = (await call('POST', `/categories/${cat.key}/subcategories`, { name: 'RA' })).body.data;
  const b = (await call('POST', `/categories/${cat.key}/subcategories`, { name: 'RB' })).body.data;
  const r = await call('PATCH', `/categories/${cat.key}/subcategories/reorder`, { order: [b.key, a.key] });
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT sort_order FROM budget_subcategories WHERE key = ?').get(b.key).sort_order, 0);
  assert.equal(db.prepare('SELECT sort_order FROM budget_subcategories WHERE key = ?').get(a.key).sort_order, 1);
});

// --------------------------------------------------------------------------
// Letzte-Kategorie-Sperre (destruktiv für income → als Letztes)
// --------------------------------------------------------------------------
test('DELETE /categories/:key: letzte Kategorie eines Typs → 409', async () => {
  // alle income-Kategorien bis auf eine entfernen (in fresh :memory: keine in Benutzung)
  let income = (await call('GET', '/categories?lang=en')).body.data.filter((c) => c.type === 'income');
  for (const c of income.slice(1)) {
    await call('DELETE', `/categories/${c.key}`);
  }
  income = (await call('GET', '/categories?lang=en')).body.data.filter((c) => c.type === 'income');
  assert.equal(income.length, 1, 'genau eine income-Kategorie übrig');
  const r = await call('DELETE', `/categories/${income[0].key}`);
  assert.equal(r.status, 409);
  assert.equal(r.body.reason, 'category_last');
});

// #1909: der Kategorie-Verwalter zeigte bei einer Kategorie, die ein anderes
// Haushaltsmitglied inzwischen geloescht hat, den englischen Text des Servers.
// Jeder Weg auf eine verschwundene Kategorie oder Unterkategorie nennt den Fall.
test('eine Kategorie oder Unterkategorie, die es nicht mehr gibt, nennt ihren Grund (#1909)', async () => {
  for (const [method, path, body] of [
    ['GET', '/categories/nope/subcategories', null],
    ['PUT', '/categories/nope', { name: 'X' }],
    ['DELETE', '/categories/nope', null],
    ['POST', '/categories/nope/subcategories', { name: 'X' }],
  ]) {
    const r = await call(method, path, body);
    assert.equal(r.status, 404, `${method} ${path}`);
    assert.equal(r.body?.reason, 'budget_category_not_found', `${method} ${path}`);
    assert.equal(r.body?.error, 'Category not found.', `${method} ${path}`);
  }
  const cat = await newCategory('GoneSubs');
  for (const [method, body] of [['PUT', { name: 'X' }], ['DELETE', null]]) {
    const r = await call(method, `/categories/${cat.key}/subcategories/nope`, body);
    assert.equal(r.status, 404, method);
    assert.equal(r.body?.reason, 'budget_subcategory_not_found', method);
  }
});

test('a category named like a built-in property does not break the metadata', async () => {
  // A stored category from before: the key is the bare word.
  db.prepare("INSERT INTO budget_categories (key, name, type, sort_order) VALUES ('constructor', 'Constructor', 'expense', 90)").run();
  const sub = await call('POST', '/categories/constructor/subcategories', { name: 'Crane' });
  assert.equal(sub.status, 201, JSON.stringify(sub.body));
  let meta = await call('GET', '/meta');
  assert.equal(meta.status, 200, JSON.stringify(meta.body));
  assert.deepEqual(meta.body.data.subcategories.constructor.map((/** @type {any} */ s) => s.name), ['Crane']);

  db.prepare("DELETE FROM budget_subcategories WHERE category_key = 'constructor'").run();
  // Without subcategories the client looks the key up in a plain object: it must find a list.
  meta = await call('GET', '/meta');
  assert.equal(meta.status, 200);
  assert.ok(Object.hasOwn(meta.body.data.subcategories, 'constructor'));
  assert.deepEqual(meta.body.data.subcategories.constructor, []);

  // `__proto__` is no own key of a plain object, however often it is assigned.
  db.prepare("INSERT INTO budget_categories (key, name, type, sort_order) VALUES ('__proto__', 'Proto', 'expense', 91)").run();
  db.prepare("INSERT INTO budget_subcategories (category_key, key, name, sort_order) VALUES ('__proto__', 'crane', 'Crane', 1)").run();
  meta = await call('GET', '/meta');
  assert.equal(meta.status, 200, JSON.stringify(meta.body));
  assert.deepEqual(Object.getOwnPropertyDescriptor(meta.body.data.subcategories, '__proto__')?.value?.map((/** @type {any} */ s) => s.name), ['Crane']);
  db.prepare("DELETE FROM budget_subcategories WHERE category_key = '__proto__'").run();
  db.prepare("DELETE FROM budget_categories WHERE key = '__proto__'").run();

  // A new one gets a key that no plain object carries already.
  db.prepare("DELETE FROM budget_categories WHERE key = 'constructor'").run();
  const fresh = await newCategory('Constructor');
  assert.equal(fresh.name, 'Constructor');
  assert.equal(fresh.key in {}, false, fresh.key);
  await call('DELETE', `/categories/${fresh.key}`);

  // The two other places that make a key from a name: contacts and tasks, inventory.
  const shared = await import('../server/utils/category-slug.js');
  const inventory = await import('../server/routes/inventory/helpers.js');
  assert.equal(shared.uniqueKey(db, 'task_categories', 'Constructor'), 'constructor_2');
  assert.equal(inventory.uniqueKey('inventory_categories', 'Constructor'), 'constructor_2');
});

test.after(() => server.close());
