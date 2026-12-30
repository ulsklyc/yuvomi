/**
 * Test: Shopping-Routen (Härtung, Coverage-Track)
 * Zweck: End-to-End über den echten Shopping-Router - härtet die bislang komplett
 *        ungetestete Route-Schicht ab (test-shopping.js prüft nur Frontend-Source
 *        per Regex). Fokus: Validierung (400), Konflikte (409 Kategorie-Dubletten),
 *        Nicht-gefunden (404), Zustandsübergänge (Kategorie-Rename kaskadiert auf
 *        shopping_items, Delete-Fallback-Umzug, Letzte-Kategorie-Sperre, Reorder),
 *        Listen-/Artikel-CRUD inkl. Gang-Sortierung, sowie der Essensplan-Import
 *        (Aggregation, on_shopping_list-Markierung, Datumsbereich).
 *        Shopping ist haushaltsweit (kein owner/visibility) → kein Auth-Gate-Teil.
 * Ausführen: node --test test/test-shopping-routes.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createShoppingDocumentsApp } from './shopping-documents-app.js';
import { BODY_LIMIT } from '../server/utils/upload-limit.js';

const dbmod = await import('../server/db.js');
const db = dbmod.get();

const U = db.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES ('u','U','x','member')`).run().lastInsertRowid;

let actor = { id: U, role: 'member' };
// At its real prefix with the central error handler (#2810): call() puts the prefix in front.
const app = await createShoppingDocumentsApp({
  mount: ['shopping'],
  // The body limit of server/index.js: a request with 40 000 ids must reach the route.
  jsonLimit: BODY_LIMIT,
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
  const res = await fetch(`${baseUrl}/api/v1/shopping${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* leer */ }
  return { status: res.status, body: json };
}

async function newList(name = 'Liste') {
  const r = await call('POST', '/', { name });
  return r.body.data.id;
}

// --------------------------------------------------------------------------
// Suggestions
// --------------------------------------------------------------------------
test('GET /suggestions: leere Query → leere Liste', async () => {
  const r = await call('GET', '/suggestions');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data, []);
});

test('GET /suggestions: Präfix liefert distinct Namen', async () => {
  const list = await newList('Sugg');
  await call('POST', `/${list}/items`, { name: 'Bananen' });
  await call('POST', `/${list}/items`, { name: 'Bananen' }); // Duplikat → DISTINCT
  const r = await call('GET', '/suggestions?q=Ban');
  assert.equal(r.status, 200);
  assert.equal(r.body.data.length, 1);
  assert.equal(r.body.data[0].name, 'Bananen');
});

test('GET /suggestions: sortiert nach zuletzt verwendet, nicht alphabetisch (#1103)', async () => {
  const list = await newList('SuggOrder');
  // Alphabetische Reihenfolge ABSICHTLICH ENTGEGEN der Einfüge-Reihenfolge
  // ("Zucchini" < "Zwiebeln", aber "Zwiebeln" kommt zuletzt): ein Rückfall auf
  // ORDER BY name ASC lieferte hier ['Zucchini', 'Zwiebeln'] und fiele durch.
  // (Review #1165: die alte Wahl war zufällig zugleich alphabetisch korrekt.)
  await call('POST', `/${list}/items`, { name: 'Zucchini' });
  await call('POST', `/${list}/items`, { name: 'Zwiebeln' });
  const r = await call('GET', '/suggestions?q=Z');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.map((s) => s.name), ['Zwiebeln', 'Zucchini']);
});

test('GET /suggestions: trägt Kategorie + Menge der zuletzt verwendeten Zeile mit (#1103)', async () => {
  const cats = await call('GET', '/categories');
  const [firstCat, secondCat] = cats.body.data;
  const list = await newList('Sugg2');
  await call('POST', `/${list}/items`, { name: 'Käse', category: firstCat.name, quantity: '200g' });
  // Die JUENGERE Zeile entscheidet (gleiche Sekunde: die groessere ID).
  await call('POST', `/${list}/items`, { name: 'Käse', category: secondCat.name, quantity: '1 Stück' });
  const r = await call('GET', '/suggestions?q=Käse');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data, [{ name: 'Käse', category: secondCat.name, quantity: '1 Stück' }]);
});

test('GET /suggestions: the last use orders the names, not the order of adding (#2806)', async () => {
  const list = await newList('Sugg3');
  await call('POST', `/${list}/items`, { name: 'Quark', quantity: '500 g' });
  await call('POST', `/${list}/items`, { name: 'Quitten', quantity: '1 kg' });
  db.prepare("UPDATE shopping_known_names SET last_used_at = '2099-01-01T00:00:00Z' WHERE name_key = 'quark'").run();

  const r = await call('GET', '/suggestions?q=Qu');
  assert.deepEqual(r.body.data.map((/** @type {{ name: string }} */ s) => s.name), ['Quark', 'Quitten']);
});

test('GET /suggestions: a name survives clearing, deleting the item and deleting the list (#2806)', async () => {
  const category = (await call('GET', '/categories')).body.data[1].name;
  const list = await newList('Sugg forget');
  const add = async (/** @type {string} */ name) => (await call('POST', `/${list}/items`, { name, category, quantity: '2' })).body.data;
  const expectSuggested = async (/** @type {string} */ name) => {
    const r = await call('GET', `/suggestions?q=${name.slice(0, 4)}`);
    assert.deepEqual(r.body.data, [{ name, category, quantity: '2' }]);
  };

  const cleared = await add('Geraeumt');
  await call('PATCH', `/items/${cleared.id}`, { is_checked: 1 });
  assert.equal((await call('DELETE', `/${list}/items/checked`)).status, 200);
  await expectSuggested('Geraeumt');

  const removed = await add('Entfernt');
  assert.equal((await call('DELETE', `/items/${removed.id}`)).status, 200);
  await expectSuggested('Entfernt');

  await add('Mitliste');
  assert.equal((await call('DELETE', `/${list}`)).status, 200);
  await expectSuggested('Mitliste');
});

test('GET /suggestions: the start is compared by the normalised key, umlauts included (#2806)', async () => {
  const list = await newList('Sugg umlaut');
  await call('POST', `/${list}/items`, { name: 'Äpfel' });
  await call('POST', `/${list}/items`, { name: 'äpfel' });
  for (const q of ['äp', 'ÄPF']) {
    const r = await call('GET', `/suggestions?q=${encodeURIComponent(q)}`);
    assert.deepEqual(r.body.data.map((/** @type {{ name: string }} */ s) => s.name), ['äpfel'], q);
  }
  // The known-names tests below start from an unknown "äpfel".
  db.prepare("DELETE FROM shopping_known_names WHERE name_key = 'äpfel'").run();
});

test('GET /suggestions: the search ignores accents, the names stay apart (#2806)', async () => {
  const list = await newList('Sugg accents');
  for (const name of ['Arroz', 'Água', 'Agua', 'Äpfel']) await call('POST', `/${list}/items`, { name });
  const suggested = async (/** @type {string} */ q) => (await call('GET', `/suggestions?q=${encodeURIComponent(q)}`)).body.data.map((/** @type {{ name: string }} */ s) => s.name);

  // Added within the same second or later: the last added comes first.
  for (const q of ['a', 'á', 'A']) assert.deepEqual((await suggested(q)).slice(0, 4), ['Äpfel', 'Agua', 'Água', 'Arroz'], q);
  for (const q of ['ag', 'ÁG']) assert.deepEqual(await suggested(q), ['Agua', 'Água'], q);
  for (const q of ['äp', 'ap']) assert.deepEqual(await suggested(q), ['Äpfel'], q);
  assert.deepEqual(await suggested('\u0301'), [], 'a lone accent is no search');

  // At most 8 matches, also past newer names that do not match.
  for (let i = 0; i < 10; i += 1) await call('POST', `/${list}/items`, { name: `Ólimit ${i}` });
  await call('POST', `/${list}/items`, { name: 'Zuletzt' });
  assert.deepEqual(await suggested('olimit'), [9, 8, 7, 6, 5, 4, 3, 2].map((i) => `Ólimit ${i}`));

  // The known-names tests below start from an unknown "äpfel".
  db.prepare("DELETE FROM shopping_known_names WHERE name_key IN ('arroz', 'água', 'agua', 'äpfel', 'zuletzt') OR name_key LIKE 'ólimit %'").run();
});

test('GET /suggestions: % and _ are plain text (#2806)', async () => {
  const list = await newList('Sugg wildcard');
  await call('POST', `/${list}/items`, { name: '%Rabatt' });
  await call('POST', `/${list}/items`, { name: '_Rest' });
  for (const [q, names] of /** @type {Array<[string, string[]]>} */ ([['%', ['%Rabatt']], ['_', ['_Rest']], ['%a', []]])) {
    const r = await call('GET', `/suggestions?q=${encodeURIComponent(q)}`);
    assert.deepEqual(r.body.data.map((/** @type {{ name: string }} */ s) => s.name), names, q);
  }
});

test('GET /suggestions: a name without category or amount answers null (#2806)', async () => {
  db.prepare("INSERT INTO shopping_known_names (name_key, name, use_count, last_used_at) VALUES ('ohnegang', 'Ohnegang', 1, '2030-01-01T00:00:00Z')").run();
  const r = await call('GET', '/suggestions?q=Ohneg');
  assert.deepEqual(r.body.data, [{ name: 'Ohnegang', category: null, quantity: null }]);
});

// --------------------------------------------------------------------------
// Listen-CRUD
// --------------------------------------------------------------------------
test('POST /: leerer Name → 400', async () => {
  const r = await call('POST', '/', { name: '  ' });
  assert.equal(r.status, 400);
});

test('POST /: legt Liste an, created_by gesetzt', async () => {
  const r = await call('POST', '/', { name: 'REWE' });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.name, 'REWE');
  const row = db.prepare('SELECT created_by FROM shopping_lists WHERE id = ?').get(r.body.data.id);
  assert.equal(row.created_by, U);
});

test('GET /: liefert Listen mit item_total/item_checked-Zählern', async () => {
  const list = await newList('Zähler');
  await call('POST', `/${list}/items`, { name: 'A' });
  const b = await call('POST', `/${list}/items`, { name: 'B' });
  await call('PATCH', `/items/${b.body.data.id}`, { is_checked: true });
  const r = await call('GET', '/');
  const found = r.body.data.find((l) => l.id === list);
  assert.equal(found.item_total, 2);
  assert.equal(found.item_checked, 1);
});

test('PUT /:listId: leerer Name → 400', async () => {
  const list = await newList();
  const r = await call('PUT', `/${list}`, { name: '' });
  assert.equal(r.status, 400);
});

test('PUT /:listId: unbekannte Liste → 404', async () => {
  const r = await call('PUT', '/999999', { name: 'X' });
  assert.equal(r.status, 404);
});

test('PUT /:listId: benennt um', async () => {
  const list = await newList('Alt');
  const r = await call('PUT', `/${list}`, { name: 'Neu' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.name, 'Neu');
});

// --------------------------------------------------------------------------
// Liste duplizieren (#1103)
// --------------------------------------------------------------------------
test('POST /:listId/duplicate: unbekannte Liste → 404', async () => {
  const r = await call('POST', '/999999/duplicate', { name: 'Kopie' });
  assert.equal(r.status, 404);
});

test('POST /:listId/duplicate: leerer Name → 400', async () => {
  const list = await newList('Original');
  const r = await call('POST', `/${list}/duplicate`, { name: '' });
  assert.equal(r.status, 400);
});

test('POST /:listId/duplicate: ganz ohne Body → 400, nicht 500 (#1165)', async () => {
  // Express 5 lässt req.body bei einem POST ohne Body undefined - ohne das
  // Optional Chaining in der Route flog hier ein TypeError (500).
  const list = await newList('OhneBody');
  const r = await call('POST', `/${list}/duplicate`);
  assert.equal(r.status, 400);
});

test('POST /:listId/duplicate: Nicht-Boolean-Flags → 400 (#1165)', async () => {
  // 'false' als String wirkte vorher wie true (jeder Nicht-false-Wert):
  // dupliziert wurde mit zurückgesetzten Haken und behaltenen Mengen, und der
  // Aufrufer erfuhr nie, dass sein Flag ignoriert wurde.
  const list = await newList('FlagTypen');
  for (const flag of ['resetChecked', 'keepQuantities', 'keepNotes']) {
    const r = await call('POST', `/${list}/duplicate`, { name: 'Kopie', [flag]: 'false' });
    assert.equal(r.status, 400, `${flag}: 'false' (String) muss abgelehnt werden`);
    // Seit #2810 die Absage des Schemas, die das Feld nennt.
    assert.deepEqual(r.body.fields, [{ path: `body/${flag}`, rule: 'type' }]);
  }
  // Echte Booleans bleiben natürlich erlaubt.
  const ok = await call('POST', `/${list}/duplicate`, {
    name: 'Kopie', resetChecked: false, keepQuantities: true, keepNotes: false,
  });
  assert.equal(ok.status, 201);
});

test('POST /:listId/duplicate: kopiert Kategorie + Handsortierung immer, unabhängig von den Flags', async () => {
  const cats = await call('GET', '/categories');
  const catName = cats.body.data[0].name;
  const list = await newList('Original');
  const a = await call('POST', `/${list}/items`, { name: 'A', category: catName });
  const b = await call('POST', `/${list}/items`, { name: 'B', category: catName });
  await call('PATCH', `/${list}/items/reorder`, { category: catName, order: [b.body.data.id, a.body.data.id] });

  const dup = await call('POST', `/${list}/duplicate`, { name: 'Kopie' });
  assert.equal(dup.status, 201);
  assert.notEqual(dup.body.data.id, list);
  assert.equal(dup.body.data.name, 'Kopie');

  const items = await call('GET', `/${dup.body.data.id}/items`);
  assert.equal(items.body.data.length, 2);
  assert.deepEqual(items.body.data.map((i) => i.name), ['B', 'A']); // Rang übernommen
  for (const i of items.body.data) assert.equal(i.category, catName);
});

test('POST /:listId/duplicate: resetChecked/keepQuantities/keepNotes steuern, was mitkommt', async () => {
  const list = await newList('Original2');
  const item = await call('POST', `/${list}/items`, {
    name: 'Milch', quantity: '2 Liter', notes: 'Bio', url: 'https://example.com',
  });
  await call('PATCH', `/items/${item.body.data.id}`, { is_checked: true });

  const dup = await call('POST', `/${list}/duplicate`, {
    name: 'Kopie2', resetChecked: false, keepQuantities: false, keepNotes: false,
  });
  const items = await call('GET', `/${dup.body.data.id}/items`);
  const copy = items.body.data[0];
  assert.equal(copy.is_checked, 1); // resetChecked:false → Häkchen bleibt
  assert.equal(copy.quantity, null);
  assert.equal(copy.notes, null);
  assert.equal(copy.url, null);
});

test('POST /:listId/duplicate: Häkchen wird standardmäßig zurückgesetzt', async () => {
  const list = await newList('Original3');
  const item = await call('POST', `/${list}/items`, { name: 'Brot' });
  await call('PATCH', `/items/${item.body.data.id}`, { is_checked: true });

  const dup = await call('POST', `/${list}/duplicate`, { name: 'Kopie3' });
  const items = await call('GET', `/${dup.body.data.id}/items`);
  assert.equal(items.body.data[0].is_checked, 0);
});

test('POST /:listId/duplicate: übernimmt weder CalDAV-Sync-Spalten noch added_from_meal/price_cents/store_id', async () => {
  const store = await call('POST', '/stores', { name: 'Netto' });
  const list = await newList('Original4');
  const item = await call('POST', `/${list}/items`, { name: 'Käse' });
  db.prepare(`
    UPDATE shopping_items
    SET external_uid = 'uid-1', external_source = 'caldav', external_object_url = 'https://caldav.example/x',
        added_from_meal = NULL, price_cents = 250, store_id = ?
    WHERE id = ?
  `).run(store.body.data.id, item.body.data.id);

  const dup = await call('POST', `/${list}/duplicate`, { name: 'Kopie4' });
  const copyId = (await call('GET', `/${dup.body.data.id}/items`)).body.data[0].id;
  const row = db.prepare('SELECT * FROM shopping_items WHERE id = ?').get(copyId);
  assert.equal(row.external_uid, null);
  assert.equal(row.external_source, 'local');
  assert.equal(row.external_object_url, null);
  assert.equal(row.added_from_meal, null);
  assert.equal(row.price_cents, null);
  // Ein Laden ist genauso eine Tatsache ueber einen EINKAUF wie der Preis
  // (Maintainer-Ruecksprache auf #1103) - eine Kopie hat beides noch nicht.
  assert.equal(row.store_id, null);
});

test('DELETE /:listId: unbekannt → 404', async () => {
  const r = await call('DELETE', '/999999');
  assert.equal(r.status, 404);
});

test('DELETE /:listId: löscht Liste + Artikel (CASCADE)', async () => {
  const list = await newList('Weg');
  await call('POST', `/${list}/items`, { name: 'X' });
  const r = await call('DELETE', `/${list}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM shopping_items WHERE list_id = ?').get(list).c, 0);
});

// --------------------------------------------------------------------------
// Artikel unter einer Liste
// --------------------------------------------------------------------------
test('POST /:listId/items: unbekannte Liste → 404', async () => {
  const r = await call('POST', '/999999/items', { name: 'X' });
  assert.equal(r.status, 404);
});

test('POST /:listId/items: ungültige Kategorie → 400', async () => {
  const list = await newList();
  const r = await call('POST', `/${list}/items`, { name: 'X', category: 'Quatsch' });
  assert.equal(r.status, 400);
});

test('POST /:listId/items: Nicht-http(s)-URL → 400', async () => {
  const list = await newList();
  const r = await call('POST', `/${list}/items`, { name: 'X', url: 'javascript:alert(1)' });
  assert.equal(r.status, 400);
});

test('POST /:listId/items: legt Artikel an, Default-Kategorie = Sonstiges (#548)', async () => {
  const list = await newList();
  const r = await call('POST', `/${list}/items`, { name: 'Milch', quantity: '1 l', url: 'https://example.com' });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.name, 'Milch');
  assert.equal(r.body.data.category, 'Sonstiges'); // die Sammelkategorie, nicht die erste (#548)
  assert.equal(r.body.data.url, 'https://example.com');
});

test('POST /:listId/items: Default bleibt Sonstiges, auch wenn der Haushalt danach eine Kategorie anlegt (#1165)', async () => {
  // Der gemessene Fehlerfall aus dem Review: POST /categories hängt Neues bei
  // MAX(sort_order)+1 an - "letzte Kategorie" wäre danach 'Baumarkt', und
  // unzusammenhängende Artikel landeten im Baumarkt statt in der Sammelkategorie.
  const baumarkt = (await call('POST', '/categories', { name: 'Baumarkt' })).body.data;
  const list = await newList();
  const r = await call('POST', `/${list}/items`, { name: 'Servietten' });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.category, 'Sonstiges');
  await call('DELETE', `/categories/${baumarkt.id}`); // geteilte DB: aufräumen
});

test('POST /:listId/items: ohne Sonstiges gewinnt die letzte Kategorie nach sort_order (#1165)', async () => {
  // Hat der Haushalt die Sammelkategorie umbenannt, greift der Rückfall auf
  // die LETZTE nach Gang-Reihenfolge - nicht die erste ('Obst & Gemüse').
  const cats = (await call('GET', '/categories')).body.data;
  const sonstiges = cats.find((c) => c.name === 'Sonstiges');
  await call('PUT', `/categories/${sonstiges.id}`, { name: 'Diverses' });
  const list = await newList();
  const r = await call('POST', `/${list}/items`, { name: 'Krimskrams' });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.category, 'Diverses'); // letzte per sort_order, nicht 'Obst & Gemüse'
  await call('PUT', `/categories/${sonstiges.id}`, { name: 'Sonstiges' }); // geteilte DB: zurückbenennen
});

test('GET /:listId/items: unbekannte Liste → 404', async () => {
  const r = await call('GET', '/999999/items');
  assert.equal(r.status, 404);
});

test('GET /:listId/items: sortiert nach Kategorie-Gang, abgehakt ans Ende', async () => {
  const list = await newList('Sortiert');
  await call('POST', `/${list}/items`, { name: 'Joghurt', category: 'Milchprodukte' }); // sort 2
  await call('POST', `/${list}/items`, { name: 'Apfel', category: 'Obst & Gemüse' });    // sort 0
  const checked = await call('POST', `/${list}/items`, { name: 'Banane', category: 'Obst & Gemüse' });
  await call('PATCH', `/items/${checked.body.data.id}`, { is_checked: true });
  const r = await call('GET', `/${list}/items`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.map((i) => i.name), ['Apfel', 'Banane', 'Joghurt']);
  assert.equal(r.body.list.id, list);
  assert.ok(Array.isArray(r.body.categories));
});

test('PATCH /items/:itemId: unbekannt → 404', async () => {
  const r = await call('PATCH', '/items/999999', { name: 'X' });
  assert.equal(r.status, 404);
});

test('PATCH /items/:itemId: leerer Name → 400', async () => {
  const list = await newList();
  const item = (await call('POST', `/${list}/items`, { name: 'X' })).body.data;
  const r = await call('PATCH', `/items/${item.id}`, { name: '' });
  assert.equal(r.status, 400);
});

test('PATCH /items/:itemId: ungültige Kategorie → 400', async () => {
  const list = await newList();
  const item = (await call('POST', `/${list}/items`, { name: 'X' })).body.data;
  const r = await call('PATCH', `/items/${item.id}`, { category: 'Quatsch' });
  assert.equal(r.status, 400);
});

test('PATCH /items/:itemId: aktualisiert Felder + is_checked', async () => {
  const list = await newList();
  const item = (await call('POST', `/${list}/items`, { name: 'X' })).body.data;
  const r = await call('PATCH', `/items/${item.id}`, { name: 'Y', quantity: '2', category: 'Backwaren', is_checked: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.name, 'Y');
  assert.equal(r.body.data.category, 'Backwaren');
  assert.equal(r.body.data.is_checked, 1);
});

test('DELETE /items/:itemId: unbekannt → 404', async () => {
  const r = await call('DELETE', '/items/999999');
  assert.equal(r.status, 404);
});

test('DELETE /items/:itemId: löscht Artikel', async () => {
  const list = await newList();
  const item = (await call('POST', `/${list}/items`, { name: 'X' })).body.data;
  const r = await call('DELETE', `/items/${item.id}`);
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM shopping_items WHERE id = ?').get(item.id).c, 0);
});

// --------------------------------------------------------------------------
// Handsortierung innerhalb einer Kategorie (#678)
// --------------------------------------------------------------------------

/** Legt drei Artikel einer Kategorie an und gibt Liste + IDs zurück. */
async function seedOrderable(cat = 'Obst & Gemüse', names = ['A', 'B', 'C']) {
  const list = await newList('Sortierbar');
  const ids = [];
  for (const name of names) {
    ids.push((await call('POST', `/${list}/items`, { name, category: cat })).body.data.id);
  }
  return { list, ids };
}

const namesOf = (listId) => call('GET', `/${listId}/items`).then((r) => r.body.data.map((i) => i.name));

test('PATCH /:listId/items/reorder: setzt die Reihenfolge innerhalb der Kategorie', async () => {
  const { list, ids } = await seedOrderable();
  const r = await call('PATCH', `/${list}/items/reorder`, {
    category: 'Obst & Gemüse',
    order: [ids[2], ids[0], ids[1]],
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.map((i) => i.name), ['C', 'A', 'B']);
  // Und dauerhaft: das nächste Laden zeigt dasselbe wie die Antwort.
  assert.deepEqual(await namesOf(list), ['C', 'A', 'B']);
});

test('PATCH /:listId/items/reorder: unbekannte Liste → 404', async () => {
  const r = await call('PATCH', '/999999/items/reorder', { category: 'Obst & Gemüse', order: [1] });
  assert.equal(r.status, 404);
});

test('PATCH /:listId/items/reorder: leeres/kein Array → 400', async () => {
  const { list } = await seedOrderable();
  assert.equal((await call('PATCH', `/${list}/items/reorder`, { category: 'Obst & Gemüse', order: [] })).status, 400);
  assert.equal((await call('PATCH', `/${list}/items/reorder`, { category: 'Obst & Gemüse' })).status, 400);
});

test('PATCH /:listId/items/reorder: fehlende oder ungültige Kategorie → 400', async () => {
  const { list, ids } = await seedOrderable();
  assert.equal((await call('PATCH', `/${list}/items/reorder`, { order: ids })).status, 400);
  assert.equal((await call('PATCH', `/${list}/items/reorder`, { category: 'Quatsch', order: ids })).status, 400);
});

test('PATCH /:listId/items/reorder: doppelte ID → 400', async () => {
  const { list, ids } = await seedOrderable();
  const r = await call('PATCH', `/${list}/items/reorder`, {
    category: 'Obst & Gemüse',
    order: [ids[0], ids[0], ids[1]],
  });
  assert.equal(r.status, 400);
});

test('PATCH /:listId/items/reorder: fremder Artikel → 400, ohne fremde Ränge zu berühren', async () => {
  const { list, ids } = await seedOrderable();
  const fremd = await seedOrderable('Backwaren', ['Brot']);
  const vorher = db.prepare('SELECT sort_order FROM shopping_items WHERE id = ?').get(fremd.ids[0]).sort_order;

  const r = await call('PATCH', `/${list}/items/reorder`, {
    category: 'Obst & Gemüse',
    order: [ids[0], ids[1], fremd.ids[0]],
  });
  assert.equal(r.status, 400);
  assert.equal(
    db.prepare('SELECT sort_order FROM shopping_items WHERE id = ?').get(fremd.ids[0]).sort_order,
    vorher,
  );
});

test('PATCH /:listId/items/reorder: Teilmenge der Kategorie → 400', async () => {
  const { list, ids } = await seedOrderable();
  // Zwei von drei: die neu vergebenen Ränge kollidierten sonst mit dem dritten.
  const r = await call('PATCH', `/${list}/items/reorder`, {
    category: 'Obst & Gemüse',
    order: [ids[1], ids[0]],
  });
  assert.equal(r.status, 400);
});

test('Neuer Artikel landet hinter den handsortierten seiner Kategorie', async () => {
  const { list, ids } = await seedOrderable();
  await call('PATCH', `/${list}/items/reorder`, { category: 'Obst & Gemüse', order: [ids[2], ids[0], ids[1]] });
  await call('POST', `/${list}/items`, { name: 'D', category: 'Obst & Gemüse' });
  assert.deepEqual(await namesOf(list), ['C', 'A', 'B', 'D']);
});

test('Auch ein direkter INSERT bekommt einen Rang (Trigger deckt alle Einfügewege ab)', async () => {
  const { list, ids } = await seedOrderable();
  await call('PATCH', `/${list}/items/reorder`, { category: 'Obst & Gemüse', order: [ids[2], ids[0], ids[1]] });

  // So fügen meals.js, recipes.js, housekeeping.js und der CalDAV-Sync ein:
  // an der Route vorbei, ohne sort_order. Ohne den Trigger stünde die Zeile mit
  // Rang 0 vor allem anderen - genau der Fehler, den die Spalte vermeiden soll.
  db.prepare(`INSERT INTO shopping_items (list_id, name, quantity, category)
              VALUES (?, 'Direkt', NULL, 'Obst & Gemüse')`).run(list);
  assert.deepEqual(await namesOf(list), ['C', 'A', 'B', 'Direkt']);
});

test('Kategoriewechsel stellt den Artikel ans Ende der neuen Kategorie', async () => {
  const { list, ids } = await seedOrderable();
  await call('POST', `/${list}/items`, { name: 'Brot', category: 'Backwaren' });
  await call('POST', `/${list}/items`, { name: 'Brezel', category: 'Backwaren' });

  // 'A' wandert zu den Backwaren: sein alter Rang 1 gilt dort nicht, sonst
  // stünde er vor Brot und Brezel.
  const r = await call('PATCH', `/items/${ids[0]}`, { category: 'Backwaren' });
  assert.equal(r.status, 200);
  assert.deepEqual(await namesOf(list), ['B', 'C', 'Brot', 'Brezel', 'A']);
});

test('Kategorie löschen: Umzügler landen hinter der Handsortierung des Ziels', async () => {
  const list = await newList('Umzug');

  // Eigene Wegwerf-Kategorie statt einer geseedeten: die Suite teilt sich eine
  // DB, und ein gelöschtes 'Backwaren' fehlte allen folgenden Tests.
  const weg = (await call('POST', '/categories', { name: 'Umzugskiste' })).body.data;

  // Das Ziel des Fallbacks ist die erste Kategorie nach sort_order.
  const ziel = (await call('GET', '/categories')).body.data[0].name;
  const zielIds = [];
  for (const name of ['Erstes', 'Zweites']) {
    zielIds.push((await call('POST', `/${list}/items`, { name, category: ziel })).body.data.id);
  }
  await call('PATCH', `/${list}/items/reorder`, { category: ziel, order: [zielIds[1], zielIds[0]] });

  const umzug = [];
  for (const name of ['Kiste A', 'Kiste B']) {
    umzug.push((await call('POST', `/${list}/items`, { name, category: 'Umzugskiste' })).body.data.id);
  }
  await call('PATCH', `/${list}/items/reorder`, { category: 'Umzugskiste', order: [umzug[1], umzug[0]] });

  assert.equal((await call('DELETE', `/categories/${weg.id}`)).status, 200);

  // Das Ziel behält seine Handsortierung, die Umzügler hängen sich in ihrer
  // eigenen dahinter - statt sich per Rang 1/2 davor zu drängen.
  assert.deepEqual(await namesOf(list), ['Zweites', 'Erstes', 'Kiste B', 'Kiste A']);
});

test('Abgehaktes bleibt am Ende der Kategorie, auch mit vorderem Rang', async () => {
  const { list, ids } = await seedOrderable();
  await call('PATCH', `/${list}/items/reorder`, { category: 'Obst & Gemüse', order: [ids[0], ids[1], ids[2]] });
  await call('PATCH', `/items/${ids[0]}`, { is_checked: true });
  // Rang 1, aber abgehakt: is_checked sortiert vor sort_order.
  assert.deepEqual(await namesOf(list), ['B', 'C', 'A']);
});

test('DELETE /:listId/items/checked: entfernt nur abgehakte, zählt', async () => {
  const list = await newList('Checked');
  const a = (await call('POST', `/${list}/items`, { name: 'A' })).body.data;
  await call('POST', `/${list}/items`, { name: 'B' });
  await call('PATCH', `/items/${a.id}`, { is_checked: true });
  const r = await call('DELETE', `/${list}/items/checked`);
  assert.equal(r.status, 200);
  assert.equal(r.body.deleted, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM shopping_items WHERE list_id = ?').get(list).c, 1);
});

test('DELETE /:listId/items/checked mit { ids }: nur die genannten, davon nur abgehakte, nur aus dieser Liste', async () => {
  const list  = await newList('Checked-Ids');
  const other = await newList('Andere');
  const a = (await call('POST', `/${list}/items`,  { name: 'A' })).body.data;
  const b = (await call('POST', `/${list}/items`,  { name: 'B' })).body.data;
  const c = (await call('POST', `/${list}/items`,  { name: 'C' })).body.data;
  const x = (await call('POST', `/${other}/items`, { name: 'X' })).body.data;
  for (const item of [a, b, x]) await call('PATCH', `/items/${item.id}`, { is_checked: true });
  // B ist abgehakt, aber nicht genannt (jemand anderes, im Undo-Fenster).
  // C ist genannt, aber nicht abgehakt (zurueckgeholt). X gehoert einer anderen Liste.
  const r = await call('DELETE', `/${list}/items/checked`, { ids: [a.id, c.id, x.id] });
  assert.equal(r.status, 200);
  assert.equal(r.body.deleted, 1, 'nur A: genannt, abgehakt, in dieser Liste');
  const names = (listId) => db.prepare('SELECT name FROM shopping_items WHERE list_id = ? ORDER BY name').all(listId).map((row) => row.name);
  assert.deepEqual(names(list), ['B', 'C']);
  assert.deepEqual(names(other), ['X'], 'eine fremde ID loescht nichts in der anderen Liste');
});

test('DELETE /:listId/items/checked: 40 000 ids sind 400 (maxItems), die Hoechstzahl geht als eine SQL-Variable durch', async () => {
  // SQLite nimmt hoechstens 32766 Host-Parameter je Anweisung; ein IN (?,?,...) je ID
  // brach ab 32766 IDs mit 500 "too many SQL variables" ab. Die Liste geht seit 5a als
  // ein JSON-Parameter an json_each (test:sql-in-list haelt 40 000 Werte), und seit 5b
  // nimmt das Schema hoechstens MAX_SHOPPING_ITEMS ids (#2810): mehr ist 400, und nichts
  // geht verloren - die Seite teilt in Happen (test:shopping-ux).
  const { MAX_SHOPPING_ITEMS } = await import('../server/openapi/array-limits.js');
  const list = await newList('Checked-Many');
  const keep = (await call('POST', `/${list}/items`, { name: 'Behalten' })).body.data;
  await call('PATCH', `/items/${keep.id}`, { is_checked: true });
  // Mit eigenem Rang: der Rang-Trigger sucht sonst je Zeile das MAX der Kategorie.
  const insert = db.prepare("INSERT INTO shopping_items (list_id, name, is_checked, sort_order) VALUES (?, ?, 1, ?)");
  const ids = db.transaction(() => Array.from({ length: MAX_SHOPPING_ITEMS }, (_v, i) => Number(insert.run(list, `Artikel ${i}`, i + 1).lastInsertRowid)))();
  const tooMany = await call('DELETE', `/${list}/items/checked`, { ids: Array.from({ length: 40000 }, (_v, i) => i + 1) });
  assert.equal(tooMany.status, 400);
  assert.deepEqual(tooMany.body.fields, [{ path: 'body/ids', rule: 'maxItems' }]);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM shopping_items WHERE list_id = ?').get(list).c, MAX_SHOPPING_ITEMS + 1, 'nichts geloescht');
  const r = await call('DELETE', `/${list}/items/checked`, { ids });
  assert.equal(r.status, 200);
  assert.equal(r.body.deleted, MAX_SHOPPING_ITEMS);
  assert.deepEqual(db.prepare('SELECT id FROM shopping_items WHERE list_id = ?').all(list).map((/** @type {{ id: number }} */ row) => row.id), [keep.id],
    'der nicht genannte abgehakte Artikel bleibt');
});

test('DELETE /:listId/items/checked: 40 000 abgehakte Artikel in Happen, mit allen Suchindex-Triggern', async () => {
  // Bis Migration 284 loeschten die Suchindex-Trigger per entity_id in der FTS5-Tabelle,
  // ein Scan ueber den ganzen Index je Zeile: 40 000 Zeilen anlegen und loeschen dauerte
  // Minuten, und ein frueherer Test schaltete die Trigger dafuer ab. Seit 284 geht jede
  // Zeile ueber ihr rowid; nichts ist abgeschaltet. Die Seite teilt in Happen zu
  // MAX_SHOPPING_ITEMS (test:shopping-ux), genau so laeuft es hier.
  const { MAX_SHOPPING_ITEMS } = await import('../server/openapi/array-limits.js');
  const list = await newList('Checked-40k');
  const insert = db.prepare("INSERT INTO shopping_items (list_id, name, is_checked, sort_order) VALUES (?, ?, 1, ?)");
  const ids = db.transaction(() => Array.from({ length: 40000 }, (_v, i) => Number(insert.run(list, `Posten ${i}`, i + 1).lastInsertRowid)))();
  const indexed = db.prepare("SELECT COUNT(*) c FROM search_index WHERE entity = 'item' AND entity_id IN (SELECT id FROM shopping_items WHERE list_id = ?)");
  assert.equal(indexed.get(list).c, 40000, 'Vorbedingung: jeder Artikel steht im Index');
  let deleted = 0;
  for (let i = 0; i < ids.length; i += MAX_SHOPPING_ITEMS) {
    const r = await call('DELETE', `/${list}/items/checked`, { ids: ids.slice(i, i + MAX_SHOPPING_ITEMS) });
    assert.equal(r.status, 200);
    deleted += r.body.deleted;
  }
  assert.equal(deleted, 40000);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM shopping_items WHERE list_id = ?').get(list).c, 0);
  const rowids = ids.map((/** @type {number} */ id) => 5 * 2 ** 40 + id);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM search_index WHERE rowid IN (SELECT value FROM json_each(?))').get(JSON.stringify(rowids)).c, 0,
    'keine Index-Zeile bleibt zurueck');
});

test('DELETE /:listId/items/checked: ein leeres oder unbrauchbares ids ist 400, kein "dann eben alle"', async () => {
  const list = await newList('Checked-400');
  const a = (await call('POST', `/${list}/items`, { name: 'A' })).body.data;
  await call('PATCH', `/items/${a.id}`, { is_checked: true });
  assert.equal((await call('DELETE', `/${list}/items/checked`, { ids: [] })).status, 400);
  assert.equal((await call('DELETE', `/${list}/items/checked`, { ids: ['a'] })).status, 400);
  assert.equal((await call('DELETE', `/${list}/items/checked`, { ids: [0] })).status, 400);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM shopping_items WHERE list_id = ?').get(list).c, 1, 'nichts geloescht');
});

test('DELETE /:listId/items/checked: unbekannte Liste ist 404', async () => {
  const r = await call('DELETE', '/999999/items/checked');
  assert.equal(r.status, 404);
  assert.equal(r.body.reason, 'shopping_list_not_found');
});

// Vorher: 500 bei Zahl als Name und bei category null, "5.0" als Menge,
// `is_checked: 'false'` hakte ab, und PATCH pruefte keine Laengen.
test('PATCH /items/:id: falsche Formen sind 400, der Artikel bleibt unveraendert', async () => {
  const list = await newList('Patch-Formen');
  for (const body of [{ name: 5 }, { name: 'X', quantity: 5 }, { name: 'X', notes: 5 }]) {
    assert.equal((await call('POST', `/${list}/items`, body)).status, 400, `POST ${JSON.stringify(body)}`);
  }
  const item = (await call('POST', `/${list}/items`, { name: 'Milch', quantity: '1 l' })).body.data;
  const bad = [
    { name: 5 },
    { name: null },
    { name: 'a'.repeat(201) },
    { quantity: 5 },
    { quantity: 'q'.repeat(101) },
    { notes: 5 },
    { category: null },
    { is_checked: 'false' },
    { is_checked: 2 },
  ];
  for (const body of bad) {
    const r = await call('PATCH', `/items/${item.id}`, body);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  const row = db.prepare('SELECT name, quantity, is_checked, notes, category FROM shopping_items WHERE id = ?').get(item.id);
  assert.deepEqual(
    { name: row.name, quantity: row.quantity, is_checked: row.is_checked, notes: row.notes, category: row.category },
    { name: 'Milch', quantity: '1 l', is_checked: 0, notes: item.notes, category: item.category },
  );

  // Was die PWA schickt, geht weiter: 0 und 1, null in Menge und Notizen.
  assert.equal((await call('PATCH', `/items/${item.id}`, { is_checked: 1 })).body.data.is_checked, 1);
  assert.equal((await call('PATCH', `/items/${item.id}`, { is_checked: 0 })).body.data.is_checked, 0);
  const cleared = await call('PATCH', `/items/${item.id}`, { quantity: null, notes: null });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.data.quantity, null);
});

// --------------------------------------------------------------------------
// Essensplan-Import
// --------------------------------------------------------------------------
test('POST /:listId/import-meal-plan: unbekannte Liste → 404', async () => {
  const r = await call('POST', '/999999/import-meal-plan', { from: '2026-06-01', to: '2026-06-07' });
  assert.equal(r.status, 404);
});

test('POST /:listId/import-meal-plan: from > to → 400', async () => {
  const list = await newList();
  const r = await call('POST', `/${list}/import-meal-plan`, { from: '2026-06-07', to: '2026-06-01' });
  assert.equal(r.status, 400);
});

test('POST /:listId/import-meal-plan: leerer Bereich → transferred/added 0', async () => {
  const list = await newList();
  const r = await call('POST', `/${list}/import-meal-plan`, { from: '2030-01-01', to: '2030-01-07' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data, { transferred: 0, added: 0, updated: 0, updated_items: [], skipped: 0, meals: 0, added_ids: [], ingredient_ids: [] });
});

test('POST /:listId/import-meal-plan: aggregiert + markiert on_shopping_list', async () => {
  const list = await newList('Import');
  const meal = db.prepare(`INSERT INTO meals (date, meal_type, title, created_by) VALUES ('2026-06-10','lunch','M',?)`).run(U).lastInsertRowid;
  const insIng = db.prepare(`INSERT INTO meal_ingredients (meal_id, name, quantity, category) VALUES (?,?,?,?)`);
  insIng.run(meal, 'Milch', '1 l', 'Milchprodukte');
  insIng.run(meal, 'Milch', '1 l', 'Milchprodukte'); // gleicher Name+Menge → aggregiert
  insIng.run(meal, 'Brot', null, 'Backwaren');
  const r = await call('POST', `/${list}/import-meal-plan`, { from: '2026-06-08', to: '2026-06-14' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.transferred, 3, 'alle drei Zutaten übertragen');
  assert.equal(r.body.data.added, 2, 'auf zwei Artikel aggregiert');
  assert.equal(r.body.data.meals, 1, 'Mahlzeiten-Zahl für die Vorschau-Copy');
  const milch = db.prepare(`SELECT quantity FROM shopping_items WHERE list_id = ? AND name = 'Milch'`).get(list);
  assert.equal(milch.quantity, '2 l', 'Mengen summiert');
  const open = db.prepare('SELECT COUNT(*) c FROM meal_ingredients WHERE meal_id = ? AND on_shopping_list = 0').get(meal).c;
  assert.equal(open, 0, 'Zutaten als übertragen markiert');
  // zweiter Import überträgt nichts mehr
  const r2 = await call('POST', `/${list}/import-meal-plan`, { from: '2026-06-08', to: '2026-06-14' });
  assert.deepEqual(r2.body.data, { transferred: 0, added: 0, updated: 0, updated_items: [], skipped: 0, meals: 0, added_ids: [], ingredient_ids: [] });
});

test('POST /:listId/import-meal-plan: preview rechnet, ohne zu schreiben (Audit A1-22)', async () => {
  const list = await newList('Preview');
  const meal = db.prepare(`INSERT INTO meals (date, meal_type, title, created_by) VALUES ('2026-07-01','dinner','P',?)`).run(U).lastInsertRowid;
  db.prepare(`INSERT INTO meal_ingredients (meal_id, name, quantity, category) VALUES (?,?,?,?)`).run(meal, 'Reis', '500 g', 'Sonstiges');
  const r = await call('POST', `/${list}/import-meal-plan`, { from: '2026-07-01', to: '2026-07-01', preview: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data, {
    transferred: 1, added: 1, updated: 0, skipped: 0, meals: 1, preview: true,
    items: [{ name: 'Reis', quantity: '500 g', outcome: 'added' }],
  });
  const items = db.prepare('SELECT COUNT(*) c FROM shopping_items WHERE list_id = ?').get(list).c;
  assert.equal(items, 0, 'Vorschau legt keine Artikel an');
  const open = db.prepare('SELECT COUNT(*) c FROM meal_ingredients WHERE meal_id = ? AND on_shopping_list = 0').get(meal).c;
  assert.equal(open, 1, 'Zutat bleibt unmarkiert');
});

test('#3792: the preview names the merged ingredients, and an excluded one stays open in the plan', async () => {
  const list = await newList('Leave out');
  const meals = ['2026-07-06', '2026-07-07'].map((day) => db.prepare(`INSERT INTO meals (date, meal_type, title, created_by) VALUES (?,'dinner','L',?)`).run(day, U).lastInsertRowid);
  const ing = db.prepare('INSERT INTO meal_ingredients (meal_id, name, quantity, category) VALUES (?,?,?,?)');
  ing.run(meals[0], 'Kartoffeln', '500 g', 'Obst & Gemüse');
  ing.run(meals[0], 'Quark', '250 g', 'Milchprodukte');
  ing.run(meals[1], 'kartoffeln ', '300 g', 'Obst & Gemüse');
  db.prepare("INSERT INTO shopping_items (list_id, name, quantity, category) VALUES (?,'quark','100 g','Milchprodukte')").run(list);
  const range = { from: '2026-07-06', to: '2026-07-07' };
  const open = () => db.prepare('SELECT name FROM meal_ingredients WHERE meal_id IN (?,?) AND on_shopping_list = 0 ORDER BY id').pluck().all(...meals);

  const all = await call('POST', `/${list}/import-meal-plan`, { ...range, preview: true });
  assert.deepEqual(all.body.data.items, [
    { name: 'Kartoffeln', quantity: '800 g', outcome: 'added' },
    { name: 'Quark', quantity: '250 g', outcome: 'updated' },
  ]);

  // The counts follow the choice, the names stay: an ingredient can be put back.
  const fewer = await call('POST', `/${list}/import-meal-plan`, { ...range, preview: true, exclude: ['KARTOFFELN'] });
  assert.deepEqual(fewer.body.data, { transferred: 1, added: 0, updated: 1, skipped: 0, meals: 1, preview: true, items: all.body.data.items });

  const done = await call('POST', `/${list}/import-meal-plan`, { ...range, exclude: ['Kartoffeln'] });
  assert.equal(done.body.data.transferred, 1);
  assert.deepEqual(db.prepare('SELECT name, quantity FROM shopping_items WHERE list_id = ?').all(list), [{ name: 'quark', quantity: '350 g' }]);
  assert.deepEqual(open(), ['Kartoffeln', 'kartoffeln '], 'left out this time, offered again next time');

  const nothing = await call('POST', `/${list}/import-meal-plan`, { ...range, exclude: ['Kartoffeln'] });
  assert.equal(nothing.body.data.transferred, 0);
  assert.equal((await call('POST', `/${list}/import-meal-plan`, { ...range, exclude: 'Kartoffeln' })).status, 400);
  assert.equal((await call('POST', `/${list}/import-meal-plan`, range)).body.data.added, 1);
  assert.deepEqual(open(), []);
});

test('#3792: an import that leaves everything out does not touch a meal planned from a recipe', async () => {
  const list = await newList('All left out');
  const recipe = db.prepare("INSERT INTO recipes (title, created_by) VALUES ('Suppe', ?)").run(U).lastInsertRowid;
  db.prepare("INSERT INTO recipe_ingredients (recipe_id, name, quantity, category) VALUES (?, 'Salz', NULL, 'Sonstiges')").run(recipe);
  const meal = db.prepare("INSERT INTO meals (date, meal_type, title, recipe_id, created_by) VALUES ('2026-07-09','dinner','Suppe',?,?)").run(recipe, U).lastInsertRowid;
  const r = await call('POST', `/${list}/import-meal-plan`, { from: '2026-07-09', to: '2026-07-09', exclude: ['salz'] });
  assert.equal(r.body.data.transferred, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meal_ingredients WHERE meal_id = ?').get(meal).c, 0);
});

test('#3792 part 2: usual ingredients CRUD normalizes names and is idempotent', async () => {
  const initial = await call('GET', '/usual-ingredients');
  assert.equal(initial.status, 200);
  assert.deepEqual(initial.body.data, []);

  assert.equal((await call('POST', '/usual-ingredients', { name: '   ' })).status, 400);
  assert.equal((await call('POST', '/usual-ingredients', { name: 42 })).status, 400);

  const created = await call('POST', '/usual-ingredients', { name: '  Oliven  Öl  ' });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.ingredient_key, 'oliven öl');
  assert.equal(created.body.data.name, 'Oliven  Öl');

  const duplicate = await call('POST', '/usual-ingredients', { name: 'oliven öl' });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.data.id, created.body.data.id);

  const second = await call('POST', '/usual-ingredients', { name: 'Salz' });
  assert.equal(second.status, 201);

  const listed = await call('GET', '/usual-ingredients');
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.data.map((/** @type {any} */ r) => r.ingredient_key), ['oliven öl', 'salz']);

  const gone = await call('DELETE', '/usual-ingredients/999999');
  assert.equal(gone.status, 404);
  assert.equal(gone.body.reason, 'shopping_usual_ingredient_not_found');

  assert.equal((await call('DELETE', `/usual-ingredients/${created.body.data.id}`)).status, 204);
  assert.equal((await call('DELETE', `/usual-ingredients/${second.body.data.id}`)).status, 204);
  assert.deepEqual((await call('GET', '/usual-ingredients')).body.data, []);
});

test('#3792 part 2: usual ingredients stay off meal-plan imports by default, survive recipe sync, and can be re-included once', async () => {
  const list = await newList('Usual import');
  const markSalt = await call('POST', '/usual-ingredients', { name: 'Salz' });
  const markOil = await call('POST', '/usual-ingredients', { name: 'Öl' });
  assert.equal(markSalt.status, 201);
  assert.equal(markOil.status, 201);

  // Recipe meal whose only ingredient is marked usual: must not materialize on import.
  const onlyUsualRecipe = db.prepare("INSERT INTO recipes (title, created_by) VALUES ('Salzwasser', ?)").run(U).lastInsertRowid;
  db.prepare("INSERT INTO recipe_ingredients (recipe_id, name, quantity, category) VALUES (?, 'salz', '1 TL', 'Sonstiges')").run(onlyUsualRecipe);
  const onlyUsualMeal = db.prepare("INSERT INTO meals (date, meal_type, title, recipe_id, created_by) VALUES ('2026-07-12','lunch','Salzwasser',?,?)").run(onlyUsualRecipe, U).lastInsertRowid;

  // Recreate recipe_ingredients rows like a provider sync does.
  db.prepare('DELETE FROM recipe_ingredients WHERE recipe_id = ?').run(onlyUsualRecipe);
  db.prepare("INSERT INTO recipe_ingredients (recipe_id, name, quantity, category) VALUES (?, '  SALZ ', '1 TL', 'Sonstiges')").run(onlyUsualRecipe);

  const mixedMeal = db.prepare("INSERT INTO meals (date, meal_type, title, created_by) VALUES ('2026-07-13','dinner','Gemüse',?)").run(U).lastInsertRowid;
  const ins = db.prepare("INSERT INTO meal_ingredients (meal_id, name, quantity, category) VALUES (?, ?, ?, 'Sonstiges')");
  ins.run(mixedMeal, 'Karotten', '500 g');
  ins.run(mixedMeal, 'öl', '2 EL');
  // The same marked name in a second meal: one name for the dialog, so it counts once.
  ins.run(mixedMeal, 'Salz', null);

  const range = { from: '2026-07-12', to: '2026-07-13' };
  const preview = await call('POST', `/${list}/import-meal-plan`, { ...range, preview: true });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.data.added, 1);
  assert.equal(preview.body.data.transferred, 1);
  assert.equal(preview.body.data.meals, 1);
  assert.equal(preview.body.data.usual_skipped, 2, 'and it says what stays at home');
  assert.deepEqual(preview.body.data.items, [
    { name: 'SALZ', quantity: '1 TL', outcome: 'added', usual: true },
    { name: 'Karotten', quantity: '500 g', outcome: 'added' },
    { name: 'öl', quantity: '2 EL', outcome: 'added', usual: true },
  ]);

  // Preview with re-included usual item counts it.
  const previewWithOil = await call('POST', `/${list}/import-meal-plan`, { ...range, preview: true, include: ['ÖL'] });
  assert.equal(previewWithOil.body.data.added, 2);
  assert.equal(previewWithOil.body.data.transferred, 2);

  // Exclude wins over include if both specify the same name.
  const previewConflict = await call('POST', `/${list}/import-meal-plan`, { ...range, preview: true, include: ['öl'], exclude: ['ÖL'] });
  assert.equal(previewConflict.body.data.added, 1);
  assert.equal(previewConflict.body.data.usual_skipped, 1, 'what was left out by hand is not counted as usual');

  // Default import leaves usual items off the list and unmaterialized/open.
  const imported = await call('POST', `/${list}/import-meal-plan`, range);
  assert.equal(imported.status, 200);
  assert.equal(imported.body.data.added, 1);
  assert.equal(imported.body.data.usual_skipped, 2);
  const nothingLeft = await call('POST', `/${list}/import-meal-plan`, range);
  assert.deepEqual([nothingLeft.body.data.transferred, nothingLeft.body.data.usual_skipped], [0, 2], 'a second import says why nothing came over');
  assert.deepEqual(db.prepare('SELECT name FROM shopping_items WHERE list_id = ? ORDER BY id').pluck().all(list), ['Karotten']);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meal_ingredients WHERE meal_id = ?').get(onlyUsualMeal).c, 0, 'only-usual recipe meal is not materialized');
  assert.deepEqual(db.prepare('SELECT name FROM meal_ingredients WHERE meal_id = ? AND on_shopping_list = 0').pluck().all(mixedMeal), ['öl', 'Salz']);

  // All-usual preview still returns the items so a user can re-check one.
  const onlyUsualPreview = await call('POST', `/${list}/import-meal-plan`, { from: '2026-07-12', to: '2026-07-12', preview: true });
  assert.equal(onlyUsualPreview.body.data.added, 0);
  assert.deepEqual(onlyUsualPreview.body.data.items, [{ name: 'SALZ', quantity: '1 TL', outcome: 'added', usual: true }]);

  // Re-including one usual item adds it once.
  const reIncluded = await call('POST', `/${list}/import-meal-plan`, { ...range, include: ['öl'] });
  assert.equal(reIncluded.body.data.added, 1);
  assert.deepEqual(db.prepare('SELECT name FROM shopping_items WHERE list_id = ? ORDER BY id').pluck().all(list), ['Karotten', 'öl']);

  // Removing the mark makes Salz included again on the next import.
  assert.equal((await call('DELETE', `/usual-ingredients/${markSalt.body.data.id}`)).status, 204);
  const afterUnmark = await call('POST', `/${list}/import-meal-plan`, { from: '2026-07-12', to: '2026-07-12' });
  assert.equal(afterUnmark.body.data.added, 1);
  assert.deepEqual(db.prepare('SELECT name FROM shopping_items WHERE list_id = ? ORDER BY id').pluck().all(list), ['Karotten', 'öl', 'SALZ']);

  // Clean up remaining mark so subsequent tests stay isolated.
  assert.equal((await call('DELETE', `/usual-ingredients/${markOil.body.data.id}`)).status, 204);
});

test('POST /:listId/import-meal-plan: was der Import antwortet, passt in EIN Rueckgaengig; mehr ist 400 vor dem Schreiben (#2810)', async () => {
  // Der Client schickt `added_ids` und `ingredient_ids` unveraendert in EINER
  // Anfrage an undo-transfer, das hoechstens MAX_SHOPPING_ITEMS je Liste nimmt.
  const { MAX_SHOPPING_ITEMS } = await import('../server/openapi/array-limits.js');
  const insMeal = db.prepare(`INSERT INTO meals (date, meal_type, title, created_by) VALUES (?, 'dinner', 'Gross', ?)`);
  const insIng = db.prepare(`INSERT INTO meal_ingredients (meal_id, name, quantity, category) VALUES (?, ?, NULL, 'Sonstiges')`);
  const plan = (/** @type {string} */ day, /** @type {number} */ n) => {
    const meal = insMeal.run(day, U).lastInsertRowid;
    db.transaction(() => { for (let i = 0; i < n; i++) insIng.run(meal, `Zutat ${day} ${i}`); })();
    return meal;
  };

  // An der Grenze: Import 200, und sein Rueckgaengig geht durch.
  const fits = await newList('Grenze-Import');
  plan('2033-01-01', MAX_SHOPPING_ITEMS);
  const imported = await call('POST', `/${fits}/import-meal-plan`, { from: '2033-01-01', to: '2033-01-01' });
  assert.equal(imported.status, 200);
  assert.equal(imported.body.data.added_ids.length, MAX_SHOPPING_ITEMS);
  const undone = await call('POST', '/items/undo-transfer', { ids: imported.body.data.added_ids, ingredient_ids: imported.body.data.ingredient_ids });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));

  // Eine Zutat mehr: Vorschau und Import sind 400 mit eigenem Grund, nichts ist geschrieben.
  const tooBig = await newList('Zu-gross-Import');
  const meal = plan('2033-02-01', MAX_SHOPPING_ITEMS + 1);
  const expected = {
    error: `A transfer takes at most ${MAX_SHOPPING_ITEMS} ingredients at a time.`, code: 400,
    reason: 'kitchen_transfer_too_large', params: { limit: MAX_SHOPPING_ITEMS },
  };
  const preview = await call('POST', `/${tooBig}/import-meal-plan`, { from: '2033-02-01', to: '2033-02-01', preview: true });
  assert.deepEqual([preview.status, preview.body], [400, expected], 'die Vorschau sagt es vor dem Import');
  const refused = await call('POST', `/${tooBig}/import-meal-plan`, { from: '2033-02-01', to: '2033-02-01' });
  assert.deepEqual([refused.status, refused.body], [400, expected]);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM shopping_items WHERE list_id = ?').get(tooBig).c, 0, 'kein Artikel');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meal_ingredients WHERE meal_id = ? AND on_shopping_list = 0').get(meal).c,
    MAX_SHOPPING_ITEMS + 1, 'keine Zutat markiert');
});

// --------------------------------------------------------------------------
// Kategorien
// --------------------------------------------------------------------------
test('GET /categories: liefert geseedete Kategorien sortiert', async () => {
  const r = await call('GET', '/categories');
  assert.equal(r.status, 200);
  assert.equal(r.body.data[0].name, 'Obst & Gemüse');
  assert.ok(r.body.data.length >= 9);
});

test('POST /categories: leerer Name → 400', async () => {
  const r = await call('POST', '/categories', { name: '' });
  assert.equal(r.status, 400);
});

test('POST /categories: Dublette (case-insensitive) → 409', async () => {
  const r = await call('POST', '/categories', { name: 'obst & gemüse' });
  assert.equal(r.status, 409);
});

test('POST /categories: legt Kategorie mit sort_order = max+1 an', async () => {
  const before = (await call('GET', '/categories')).body.data;
  const maxOrder = Math.max(...before.map((c) => c.sort_order));
  const r = await call('POST', '/categories', { name: 'Süßwaren' });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.icon, 'tag');
  assert.equal(r.body.data.sort_order, maxOrder + 1);
});

test('PUT /categories/:catId: unbekannt → 404', async () => {
  const r = await call('PUT', '/categories/999999', { name: 'X' });
  assert.equal(r.status, 404);
});

test('PUT /categories/:catId: Namenskonflikt → 409', async () => {
  const cat = (await call('POST', '/categories', { name: 'RenameKonflikt' })).body.data;
  const r = await call('PUT', `/categories/${cat.id}`, { name: 'Backwaren' });
  assert.equal(r.status, 409);
});

test('PUT /categories/:catId: Umbenennen kaskadiert auf shopping_items', async () => {
  const cat = (await call('POST', '/categories', { name: 'KaskKat' })).body.data;
  const list = await newList();
  await call('POST', `/${list}/items`, { name: 'Ware', category: 'KaskKat' });
  const r = await call('PUT', `/categories/${cat.id}`, { name: 'KaskKat2' });
  assert.equal(r.status, 200);
  const item = db.prepare(`SELECT category FROM shopping_items WHERE list_id = ? AND name = 'Ware'`).get(list);
  assert.equal(item.category, 'KaskKat2', 'Artikel-Kategorie mitumbenannt');
});

// Rezepte, Mahlzeiten, Serien und Vorrat speichern den Kategorie-NAMEN als Text
// und reichen ihn beim Uebertragen unveraendert an die Liste weiter. Vorher zog
// das Umbenennen nur shopping_items mit: die Zutaten eines Rezepts landeten
// danach unter dem alten Namen ganz unten, und PATCH lehnte das Abhaken mit
// "Invalid category" ab.
function kuechenZeilenMit(kategorie) {
  const recipe = db.prepare(`INSERT INTO recipes (title, created_by) VALUES ('Bolognese', ?)`).run(U).lastInsertRowid;
  db.prepare(`INSERT INTO recipe_ingredients (recipe_id, name, category) VALUES (?, 'Hackfleisch', ?)`).run(recipe, kategorie);
  const meal = db.prepare(`INSERT INTO meals (date, meal_type, title, created_by) VALUES ('2026-08-03','dinner','M',?)`).run(U).lastInsertRowid;
  db.prepare(`INSERT INTO meal_ingredients (meal_id, name, category) VALUES (?, 'Karotten', ?)`).run(meal, kategorie);
  const tpl = db.prepare(`INSERT INTO meal_recurrence_templates (start_date, weekday, meal_type, title, created_by) VALUES ('2026-08-03', 1, 'dinner', 'S', ?)`).run(U).lastInsertRowid;
  db.prepare(`INSERT INTO meal_recurrence_ingredients (template_id, name, category) VALUES (?, 'Sellerie', ?)`).run(tpl, kategorie);
  db.prepare(`INSERT INTO pantry_items (name, category) VALUES ('Passata', ?)`).run(kategorie);
  db.prepare(`INSERT INTO pantry_products (name, unit, category) VALUES ('Passata', 'pcs', ?)`).run(kategorie);
  return { recipe, meal };
}
const KUECHEN_TABELLEN = ['recipe_ingredients', 'meal_ingredients', 'meal_recurrence_ingredients', 'pantry_items', 'pantry_products'];
const kategorienIn = (name) => Object.fromEntries(KUECHEN_TABELLEN.map((t) => [
  t, db.prepare(`SELECT COUNT(*) c FROM ${t} WHERE category = ?`).get(name).c,
]));

test('PUT /categories/:catId: Umbenennen kaskadiert auf Rezepte, Mahlzeiten und Vorrat', async () => {
  const cat = (await call('POST', '/categories', { name: 'Fleischtheke' })).body.data;
  const { recipe } = kuechenZeilenMit('Fleischtheke');
  db.prepare(`INSERT INTO meals (date, meal_type, title, recipe_id, created_by) VALUES ('2026-08-04','dinner','Bolognese',?,?)`).run(recipe, U);

  assert.equal((await call('PUT', `/categories/${cat.id}`, { name: 'Metzger' })).status, 200);
  const alle = Object.fromEntries(KUECHEN_TABELLEN.map((t) => [t, 1]));
  assert.deepEqual(kategorienIn('Metzger'), alle, 'jede Kuechen-Tabelle traegt den neuen Namen');
  assert.deepEqual(kategorienIn('Fleischtheke'), Object.fromEntries(KUECHEN_TABELLEN.map((t) => [t, 0])));

  // Der Weg, auf dem es auffiel: das Rezept auf die Liste, dann abhaken.
  const list = await newList('Bolognese');
  assert.equal((await call('POST', `/${list}/import-meal-plan`, { from: '2026-08-04', to: '2026-08-04' })).status, 200);
  const hack = db.prepare(`SELECT id, category FROM shopping_items WHERE list_id = ? AND name = 'Hackfleisch'`).get(list);
  assert.equal(hack.category, 'Metzger', 'die Zutat steht in ihrer Gruppe, nicht unter dem alten Namen');
  assert.equal((await call('PATCH', `/items/${hack.id}`, { is_checked: 1 })).status, 200, 'abhaken geht');
});

test('DELETE /categories/:catId: unbekannt → 404', async () => {
  const r = await call('DELETE', '/categories/999999');
  assert.equal(r.status, 404);
});

test('DELETE /categories/:catId: verschiebt Artikel auf Fallback + löscht', async () => {
  const cat = (await call('POST', '/categories', { name: 'DelKat' })).body.data;
  const list = await newList();
  await call('POST', `/${list}/items`, { name: 'DelWare', category: 'DelKat' });
  const r = await call('DELETE', `/categories/${cat.id}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM shopping_categories WHERE id = ?').get(cat.id).c, 0);
  const item = db.prepare(`SELECT category FROM shopping_items WHERE list_id = ? AND name = 'DelWare'`).get(list);
  assert.equal(item.category, 'Obst & Gemüse', 'auf erste verbleibende Kategorie (sort_order) verschoben');
});

test('DELETE /categories/:catId: Rezepte, Mahlzeiten und Vorrat ziehen auf den Fallback um', async () => {
  const cat = (await call('POST', '/categories', { name: 'Feinkost' })).body.data;
  kuechenZeilenMit('Feinkost');
  const vorher = kategorienIn('Obst & Gemüse');
  assert.equal((await call('DELETE', `/categories/${cat.id}`)).status, 200);
  assert.deepEqual(kategorienIn('Feinkost'), Object.fromEntries(KUECHEN_TABELLEN.map((t) => [t, 0])), 'kein Verweis auf die geloeschte Kategorie');
  const nachher = kategorienIn('Obst & Gemüse');
  for (const t of KUECHEN_TABELLEN) assert.equal(nachher[t], vorher[t] + 1, `${t} auf den Fallback`);
});

test('PATCH /categories/reorder: leeres/kein Array → 400', async () => {
  const r = await call('PATCH', '/categories/reorder', { order: [] });
  assert.equal(r.status, 400);
});

test('PATCH /categories/reorder: setzt sort_order gemäß Reihenfolge', async () => {
  const cats = (await call('GET', '/categories')).body.data;
  const reversed = cats.map((c) => c.id).reverse();
  const r = await call('PATCH', '/categories/reorder', { order: reversed });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.map((c) => c.id), reversed, 'neue Reihenfolge angewandt');
});

// --------------------------------------------------------------------------
// Letzte-Kategorie-Sperre (destruktiv → als Letztes, nichts danach)
// --------------------------------------------------------------------------
test('DELETE /categories/:catId: letzte Kategorie kann nicht gelöscht werden', async () => {
  let cats = (await call('GET', '/categories')).body.data;
  // bis auf eine herunterlöschen
  for (const c of cats.slice(1)) {
    await call('DELETE', `/categories/${c.id}`);
  }
  cats = (await call('GET', '/categories')).body.data;
  assert.equal(cats.length, 1, 'genau eine Kategorie übrig');
  const r = await call('DELETE', `/categories/${cats[0].id}`);
  assert.equal(r.status, 400);
  assert.match(r.body.error, /last category/i);
});

test.after(() => server.close());

// --------------------------------------------------------
// Preis und Laden am Artikel (#1003, erster Schnitt)
// --------------------------------------------------------

test('POST /stores: derselbe Laden zweimal ist kein Fehler, sondern schon da', async () => {
  const erst = await call('POST', '/stores', { name: 'REWE' });
  assert.equal(erst.status, 201);
  const nochmal = await call('POST', '/stores', { name: 'rewe' });
  assert.equal(nochmal.status, 200, 'gleicher Name in anderer Schreibweise gibt die vorhandene Zeile');
  assert.equal(nochmal.body.data.id, erst.body.data.id);
});

test('PATCH /items: Preis in Cent und Laden werden gespeichert', async () => {
  const store = (await call('POST', '/stores', { name: 'Aldi' })).body.data;
  const list = (await call('POST', '/', { name: 'Preisliste' })).body.data;
  const item = (await call('POST', `/${list.id}/items`, { name: 'Butter' })).body.data;

  const r = await call('PATCH', `/items/${item.id}`, { is_checked: 1, price_cents: 249, store_id: store.id });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.price_cents, 249);
  assert.equal(r.body.data.store_id, store.id);
});

test('PATCH /items: ohne die Felder bleibt der Preis stehen, null loescht ihn', async () => {
  // Der wichtigere Fall ist der erste: ein Teil-Update, etwa das Umsortieren
  // oder ein neuer Name, darf einen bezahlten Preis nicht abraeumen.
  const list = (await call('POST', '/', { name: 'Preisliste 2' })).body.data;
  const item = (await call('POST', `/${list.id}/items`, { name: 'Milch' })).body.data;
  await call('PATCH', `/items/${item.id}`, { price_cents: 129 });

  const ohne = await call('PATCH', `/items/${item.id}`, { name: 'Milch 1,5%' });
  assert.equal(ohne.body.data.price_cents, 129, 'ohne Feld unveraendert');

  const leer = await call('PATCH', `/items/${item.id}`, { price_cents: null });
  assert.equal(leer.body.data.price_cents, null, 'null loescht');
});

test('PATCH /items: unsinniger Preis und unbekannter Laden werden abgelehnt', async () => {
  const list = (await call('POST', '/', { name: 'Preisliste 3' })).body.data;
  const item = (await call('POST', `/${list.id}/items`, { name: 'Brot' })).body.data;
  assert.equal((await call('PATCH', `/items/${item.id}`, { price_cents: -1 })).status, 400);
  assert.equal((await call('PATCH', `/items/${item.id}`, { price_cents: 1.5 })).status, 400);
  assert.equal((await call('PATCH', `/items/${item.id}`, { store_id: 999999 })).status, 400);
});

test('DELETE /stores/:id laesst den bezahlten Preis stehen', async () => {
  // Was einmal bezahlt wurde, bleibt wahr - auch wenn der Laden aus der
  // verwalteten Liste verschwindet. Der Fremdschluessel steht deshalb auf
  // SET NULL und nicht auf CASCADE.
  const store = (await call('POST', '/stores', { name: 'Tegut' })).body.data;
  const list = (await call('POST', '/', { name: 'Preisliste 4' })).body.data;
  const item = (await call('POST', `/${list.id}/items`, { name: 'Kaese' })).body.data;
  await call('PATCH', `/items/${item.id}`, { price_cents: 399, store_id: store.id });

  assert.equal((await call('DELETE', `/stores/${store.id}`)).status, 204);

  const nachher = (await call('GET', `/${list.id}/items`)).body.data.find((i) => i.id === item.id);
  assert.equal(nachher.price_cents, 399, 'der Preis bleibt');
  assert.equal(nachher.store_id, null, 'nur der Laden ist weg');
});

// --------------------------------------------------------------------------
// #1909: der Server benennt den Fall (`reason`), die App besitzt den Satz.
// Jeder Fall hier ist einer, den ein NUTZER erreicht - meist, weil jemand
// anderes im Haushalt inzwischen etwas geloescht oder gleich benannt hat.
// `error` und Status bleiben, was sie waren; `reason` kommt dazu.
// --------------------------------------------------------------------------
const GONE = 999999;

async function newItem(list, name = 'Ding') {
  return (await call('POST', `/${list}/items`, { name })).body.data.id;
}

test('#1909 doppelte Kategorie: 409 mit reason category_exists, beim Anlegen und Umbenennen', async () => {
  const first = await call('POST', '/categories', { name: 'Reason-Kat A' });
  assert.equal(first.status, 201);
  const second = await call('POST', '/categories', { name: 'Reason-Kat B' });
  const dupCreate = await call('POST', '/categories', { name: 'Reason-Kat A' });
  assert.deepEqual([dupCreate.status, dupCreate.body.reason, dupCreate.body.code], [409, 'category_exists', 409]);
  assert.equal(dupCreate.body.error, 'Category already exists.');
  const dupRename = await call('PUT', `/categories/${second.body.data.id}`, { name: 'Reason-Kat A' });
  assert.deepEqual([dupRename.status, dupRename.body.reason], [409, 'category_exists']);
});

test('#1909 inzwischen geloeschte Kategorie: 404 mit reason, beim Umbenennen und Loeschen', async () => {
  const rename = await call('PUT', `/categories/${GONE}`, { name: 'Egal' });
  assert.deepEqual([rename.status, rename.body.reason], [404, 'shopping_category_not_found']);
  const remove = await call('DELETE', `/categories/${GONE}`);
  assert.deepEqual([remove.status, remove.body.reason], [404, 'shopping_category_not_found']);
});

test('#1909 Artikel in eine inzwischen geloeschte Kategorie: 400 mit reason', async () => {
  const list = await newList('Reason-Kategorie');
  const item = await newItem(list);
  const r = await call('PATCH', `/items/${item}`, { category: 'Gibt es nicht mehr' });
  assert.deepEqual([r.status, r.body.reason], [400, 'shopping_category_not_found']);
});

test('#1909 doppelter Laden beim Umbenennen: 409 mit reason, der Satz ist englisch', async () => {
  const a = await call('POST', '/stores', { name: 'Reason-Laden A' });
  const b = await call('POST', '/stores', { name: 'Reason-Laden B' });
  const r = await call('PUT', `/stores/${b.body.data.id}`, { name: 'reason-laden a' });
  assert.deepEqual([r.status, r.body.reason, r.body.error], [409, 'shopping_store_exists', 'Store already exists.']);
  assert.ok(a.body.data.id);
});

test('#1909 inzwischen geloeschter Laden: reason am Verwalter (404) und am Artikel (400)', async () => {
  const rename = await call('PUT', `/stores/${GONE}`, { name: 'Egal' });
  assert.deepEqual([rename.status, rename.body.reason], [404, 'shopping_store_not_found']);
  const remove = await call('DELETE', `/stores/${GONE}`);
  assert.deepEqual([remove.status, remove.body.reason], [404, 'shopping_store_not_found']);

  const list = await newList('Reason-Laden');
  const item = await newItem(list);
  const r = await call('PATCH', `/items/${item}`, { store_id: GONE });
  assert.deepEqual([r.status, r.body.reason, r.body.error], [400, 'shopping_store_not_found', 'Unknown store.']);
});

test('#1909 Artikel verschieben, Zielliste inzwischen geloescht: 400 mit reason shopping_list_not_found', async () => {
  const from = await newList('Reason-Von');
  const to = await newList('Reason-Nach');
  const item = await newItem(from);
  assert.equal((await call('DELETE', `/${to}`)).status, 200);
  const r = await call('PATCH', `/items/${item}`, { list_id: to });
  assert.deepEqual([r.status, r.body.reason, r.body.error], [400, 'shopping_list_not_found', 'Unknown list.']);
});

test('#1909 inzwischen geloeschter Artikel: 404 mit reason, beim Aendern und Loeschen', async () => {
  const patch = await call('PATCH', `/items/${GONE}`, { is_checked: 1 });
  assert.deepEqual([patch.status, patch.body.reason], [404, 'shopping_item_not_found']);
  const remove = await call('DELETE', `/items/${GONE}`);
  assert.deepEqual([remove.status, remove.body.reason], [404, 'shopping_item_not_found']);
});

test('#1909 inzwischen geloeschte Liste: jede Route, die an ihr arbeitet, nennt den Fall', async () => {
  const today = '2026-01-05';
  for (const [method, path, body] of [
    ['PUT', `/${GONE}`, { name: 'Neu' }],
    ['POST', `/${GONE}/duplicate`, { name: 'Kopie' }],
    ['DELETE', `/${GONE}`],
    ['GET', `/${GONE}/items`],
    ['PATCH', `/${GONE}/items/reorder`, { category: 'Sonstiges', order: [1] }],
    ['POST', `/${GONE}/items`, { name: 'Milch' }],
    ['POST', `/${GONE}/send`, { userId: U }],
    ['POST', `/${GONE}/import-meal-plan`, { from: today, to: today }],
    ['POST', `/${GONE}/import-pantry`, { items: [] }],
  ]) {
    const r = await call(method, path, body);
    assert.deepEqual([r.status, r.body?.reason, r.body?.error], [404, 'shopping_list_not_found', 'List not found.'], `${method} ${path}`);
  }
});

test('#1909 eine Validierung, die nur ein Aufrufer der API ausloest, nennt keinen Fall', async () => {
  const list = await newList('Reason-Ohne');
  const item = await newItem(list);
  // Seit #2810 weist das Schema die Form ab: sein Grund ist `validation`, kein
  // Fall des Moduls. Was der Handler behaelt, bleibt ohne Grund.
  for (const [method, path, body, reason] of [
    ['PATCH', '/categories/reorder', { order: [] }, 'validation'],
    ['PATCH', `/items/${item}`, { list_id: 'x' }, 'validation'],
    ['PATCH', `/items/${item}`, { store_id: 'x' }, 'validation'],
    ['PUT', '/stores/0', { name: 'x' }, undefined],
  ]) {
    const r = await call(method, path, body);
    assert.equal(r.status, 400, `${method} ${path}`);
    assert.equal(r.body.reason, reason, `${method} ${path}`);
  }
});

test('Kaufhistorie: abgehakter Artikel mit Preis traegt sich ein (#1003)', async () => {
  const store = (await call('POST', '/stores', { name: 'Lidl' })).body.data;
  const list = (await call('POST', '/', { name: 'Historieliste' })).body.data;
  const item = (await call('POST', `/${list.id}/items`, { name: 'Bio-Eier' })).body.data;

  // Noch nicht abgehakt -> keine Historie
  await call('PATCH', `/items/${item.id}`, { price_cents: 299, store_id: store.id });
  let hist = await call('GET', `/price-history?name=Bio-Eier`);
  assert.equal(hist.body.data.length, 0, 'nicht abgehakt = noch kein Kauf');

  // Jetzt abhaken -> Historieeintrag entsteht
  await call('PATCH', `/items/${item.id}`, { is_checked: 1 });
  hist = await call('GET', `/price-history?name=Bio-Eier`);
  assert.equal(hist.body.data.length, 1);
  assert.equal(hist.body.data[0].item_name, 'Bio-Eier');
  assert.equal(hist.body.data[0].price_cents, 299);
  assert.equal(hist.body.data[0].store_id, store.id);
  assert.equal(hist.body.data[0].store_name, 'Lidl');

  // Eigener Kauf des noch auf der Liste liegenden Artikels wird bei exclude_item_id ausgeblendet (#1003)
  const excluded = await call('GET', `/price-history?name=Bio-Eier&exclude_item_id=${item.id}`);
  assert.equal(excluded.body.data.length, 0, 'eigener Kauf des Artikels wird ausgeblendet');

  // Groß-/Kleinschreibung wird ignoriert
  const lower = await call('GET', `/price-history?name=bio-eier`);
  assert.equal(lower.body.data.length, 1, 'case-insensitive Abfrage');
  assert.equal(lower.body.data[0].price_cents, 299);

  // Preis nachträglich korrigieren aktualisiert denselben Eintrag
  await call('PATCH', `/items/${item.id}`, { price_cents: 329 });
  hist = await call('GET', `/price-history?name=Bio-Eier`);
  assert.equal(hist.body.data.length, 1, 'kein Duplikat beim Korrigieren');
  assert.equal(hist.body.data[0].price_cents, 329);

  // Haken entfernen nimmt den unvollendeten Kauf zurueck
  await call('PATCH', `/items/${item.id}`, { is_checked: 0 });
  hist = await call('GET', `/price-history?name=Bio-Eier`);
  assert.equal(hist.body.data.length, 0, 'Haken entfernt = Eintrag zurueckgenommen');

  // Erneut abhaken und dann Liste leeren ("Remove checked")
  await call('PATCH', `/items/${item.id}`, { is_checked: 1 });
  assert.equal((await call('GET', `/price-history?name=Bio-Eier`)).body.data.length, 1);

  const del = await call('DELETE', `/${list.id}/items/checked`);
  assert.equal(del.status, 200);

  // Nach dem Loeschen bleibt der Kauf in der Historie dauerhaft erhalten!
  hist = await call('GET', `/price-history?name=Bio-Eier`);
  assert.equal(hist.body.data.length, 1, 'dauerhaft erhalten nach checked clear');
  assert.equal(hist.body.data[0].price_cents, 329);

  // Einzeln geloeschter abgehakter Artikel nimmt seinen Kauf zurueck (verworfen / nicht gekauft)
  const item2 = (await call('POST', `/${list.id}/items`, { name: 'Kaffee' })).body.data;
  await call('PATCH', `/items/${item2.id}`, { price_cents: 499, is_checked: 1 });
  hist = await call('GET', `/price-history?name=Kaffee`);
  assert.equal(hist.body.data.length, 1);

  await call('DELETE', `/items/${item2.id}`);
  hist = await call('GET', `/price-history?name=Kaffee`);
  assert.equal(hist.body.data.length, 0, 'einzeln geloescht = Kauf verworfen');
});

test('Kaufhistorie: exclude_item_id blendet nur den eigenen Kauf aus, aeltere bleiben (#1003)', async () => {
  const list = (await call('POST', '/', { name: 'Ausblendliste' })).body.data;

  // Ein aelterer Kauf, abgehakt und von der Liste geraeumt
  const old = (await call('POST', `/${list.id}/items`, { name: 'Dinkelmehl' })).body.data;
  await call('PATCH', `/items/${old.id}`, { price_cents: 189, is_checked: 1 });
  assert.equal((await call('DELETE', `/${list.id}/items/checked`)).status, 200);

  // Derselbe Artikel liegt erneut auf der Liste und ist abgehakt
  const current = (await call('POST', `/${list.id}/items`, { name: 'Dinkelmehl' })).body.data;
  await call('PATCH', `/items/${current.id}`, { price_cents: 209, is_checked: 1 });
  assert.equal((await call('GET', '/price-history?name=Dinkelmehl')).body.data.length, 2);

  const r = await call('GET', `/price-history?name=Dinkelmehl&exclude_item_id=${current.id}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.map((p) => p.price_cents), [189], 'nur der aeltere Kauf bleibt');
});

test('Kaufhistorie: exclude_item_id ohne gueltige ID ist ein 400 (#1003)', async () => {
  for (const raw of ['abc', '0', '-3', '1.5']) {
    const r = await call('GET', `/price-history?name=Dinkelmehl&exclude_item_id=${encodeURIComponent(raw)}`);
    assert.equal(r.status, 400, `exclude_item_id=${raw}`);
  }
});

test('Kaufhistorie: "Abgehakte loeschen" erfasst noch nicht registrierte abgehakte Artikel (#1003)', async () => {
  const store = (await call('POST', '/stores', { name: 'Edeka' })).body.data;
  const list = (await call('POST', '/', { name: 'CalDAV-Liste' })).body.data;
  const item = (await call('POST', `/${list.id}/items`, { name: 'Hafermilch' })).body.data;

  // Direkt in der DB als abgehakt mit Preis markieren (ohne ueber PATCH /items/:id zu gehen,
  // z.B. abgehakt ueber Apple Reminders / CalDAV oder vor dem Update)
  db.prepare('UPDATE shopping_items SET is_checked = 1, price_cents = 199, store_id = ? WHERE id = ?').run(store.id, item.id);

  // Vor dem Loeschen: noch kein Kauf in der Historie
  let hist = await call('GET', '/price-history?name=Hafermilch');
  assert.equal(hist.body.data.length, 0, 'vor dem Loeschen noch kein Eintrag');

  // "Abgehakte loeschen" (Remove checked) ausfuehren
  const res = await call('DELETE', `/${list.id}/items/checked`);
  assert.equal(res.status, 200);

  // Jetzt muss der Eintrag durch die Schleife in DELETE /checked entstanden sein!
  hist = await call('GET', '/price-history?name=Hafermilch');
  assert.equal(hist.body.data.length, 1, 'Kauf durch "Abgehakte loeschen" erfasst');
  assert.equal(hist.body.data[0].item_name, 'Hafermilch');
  assert.equal(hist.body.data[0].price_cents, 199);
  assert.equal(hist.body.data[0].store_id, store.id);
  assert.equal(hist.body.data[0].store_name, 'Edeka');
});

test('Kaufhistorie: Bearbeiten eines bereits abgehakten Artikels aendert nicht das Kaufdatum (#1003)', async () => {
  const list = (await call('POST', '/', { name: 'Datumstest' })).body.data;
  const item = (await call('POST', `/${list.id}/items`, { name: 'Tee' })).body.data;
  await call('PATCH', `/items/${item.id}`, { price_cents: 250, is_checked: 1 });

  // Kaufdatum kuenstlich zurueckdatieren
  const yesterday = '2026-10-25T10:00:00Z';
  db.prepare('UPDATE shopping_purchases SET purchased_at = ? WHERE shopping_item_id = ?').run(yesterday, item.id);

  // Artikel nachtraeglich umbenennen / Preis aendern
  await call('PATCH', `/items/${item.id}`, { price_cents: 270 });

  const hist = await call('GET', '/price-history?name=Tee');
  assert.equal(hist.body.data.length, 1);
  assert.equal(hist.body.data[0].price_cents, 270);
  assert.equal(hist.body.data[0].purchased_at, yesterday, 'Kaufdatum bleibt erhalten');
});

test('Kaufhistorie: estimated_price_cents liefert den zuletzt gezahlten Preis (#1003)', async () => {
  const list = (await call('POST', '/', { name: 'Schaetzpreisliste' })).body.data;

  // 1. Artikel ohne Kaufhistorie -> estimated_price_cents ist null
  const neu = (await call('POST', `/${list.id}/items`, { name: 'Kaffee' })).body.data;
  assert.equal(neu.estimated_price_cents, null);

  // 2. Kauf registrieren (abhaken mit Preis)
  await call('PATCH', `/items/${neu.id}`, { price_cents: 349, is_checked: 1 });

  // 3. Neuer Artikel mit demselben Namen (auch case-insensitive) erhaelt den Schaetzpreis
  const zweiter = (await call('POST', `/${list.id}/items`, { name: 'kaffee' })).body.data;
  assert.equal(zweiter.estimated_price_cents, 349);

  // 4. Auch beim Laden der Liste vorhanden
  const items = (await call('GET', `/${list.id}/items`)).body.data;
  const geladen = items.find((/** @type {{ id: number }} */ i) => i.id === zweiter.id);
  assert.equal(geladen.estimated_price_cents, 349);

  // 5. Bei PATCH auf den Artikel bleibt/aktualisiert sich estimated_price_cents
  const gepatcht = (await call('PATCH', `/items/${zweiter.id}`, { quantity: '500g' })).body.data;
  assert.equal(gepatcht.estimated_price_cents, 349);
});

test('a category name with a NUL character does not break the lists', async () => {
  const list = await newList('Odd names');
  assert.equal((await call('POST', `/${list}/items`, { name: 'Milk' })).status, 201);
  // Stored before the schema refused it, first in the order of the shop.
  const name = 'Odd\u0000name';
  const id = db.prepare("INSERT INTO shopping_categories (name, icon, sort_order) VALUES (?, 'tag', -1)").run(name).lastInsertRowid;
  db.prepare("INSERT INTO shopping_items (list_id, name, category) VALUES (?, 'Nut', ?)").run(list, name);
  const items = await call('GET', `/${list}/items`);
  assert.equal(items.status, 200, JSON.stringify(items.body));
  assert.deepEqual(items.body.data.map((/** @type {any} */ i) => i.name), ['Nut', 'Milk']);

  for (const [method, path] of [['POST', '/categories'], ['PUT', `/categories/${id}`]]) {
    const refused = await call(method, path, { name: 'x\u0000' });
    assert.equal(refused.status, 400, `${method} ${path}`);
    assert.deepEqual(refused.body.fields, [{ path: 'body/name', rule: 'pattern' }], JSON.stringify(refused.body));
  }
  // The stored one can still be renamed.
  assert.equal((await call('PUT', `/categories/${id}`, { name: "Baker's" })).status, 200);
  assert.deepEqual((await call('GET', `/${list}/items`)).body.data.map((/** @type {any} */ i) => i.name), ['Nut', 'Milk']);
  assert.equal((await call('DELETE', `/categories/${id}`)).status, 200);
});
