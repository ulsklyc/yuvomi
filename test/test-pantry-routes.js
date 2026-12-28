/**
 * Test: Vorrats-Routen (#596)
 * Zweck: End-to-End über den echten Pantry-Router plus die Gegenrichtung im
 *        Einkaufs-Router. Fokus: Validierung (400), Nicht-gefunden (404),
 *        Mengen-Normalisierung (Rundung, Klemmung, Default 1 statt 0),
 *        Einheiten-Normalisierung statt Ablehnung, Lagerort-Guards (letzter Ort,
 *        Namenskonflikt, ON DELETE SET NULL erhält den Bestand), PATCH als
 *        Teil-Update sowie beide Import-Richtungen inklusive Chargen-Regel
 *        (gleiches MHD addiert, abweichendes MHD legt eine neue Zeile an).
 *        Persistenz jeweils per DB-Assertion belegt.
 * Ausführen: node --test test/test-pantry-routes.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { buildOpenApiSpec } from '../server/openapi.js';
import { responseValidator } from './openapi-response-validator.js';

const dbmod = await import('../server/db.js');
const { default: pantryRouter } = await import('../server/routes/pantry.js');
const { default: shoppingRouter } = await import('../server/routes/shopping/index.ts');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const db = dbmod.get();

const USER = db.prepare(`
  INSERT INTO users (username, display_name, password_hash, role)
  VALUES ('owner', 'Owner', 'x', 'member')
`).run().lastInsertRowid;

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(defaultEmptyBody);
app.use((req, _res, next) => {
  req.authUserId = USER;
  req.authRole = 'member';
  req.session = { userId: USER, role: 'member' };
  next();
});
// At their real prefix: validateRequest() reads the operation from the mount (#2810).
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => { if (/^\/(pantry|shopping)(\/|\?|$)/.test(req.url)) req.url = `/api/v1${req.url}`; next(); });
app.use('/api/v1/pantry', pantryRouter);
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

const itemRow = (id) => db.prepare('SELECT * FROM pantry_items WHERE id = ?').get(id);

// #3346: ohne diesen Pruefer koennte die Antwort vom Dokument abweichen, ohne
// dass ein Test es merkt - GET /pantry hatte bis dahin gar kein 200-Schema.
const spec = buildOpenApiSpec({}, 'test');
const validate = responseValidator(spec);

// --------------------------------------------------------------------------
// Lagerorte
// --------------------------------------------------------------------------
test('GET /pantry/locations: fünf Seed-Orte in Sortierreihenfolge', async () => {
  const r = await call('GET', '/pantry/locations');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.map((l) => l.name),
    ['Vorratsschrank', 'Kühlschrank', 'Gefrierschrank', 'Keller', 'Sonstiges']);
  assert.equal(r.body.data[1].icon, 'refrigerator');
});

test('POST /pantry/locations: doppelter Name → 409 (NOCASE)', async () => {
  const r = await call('POST', '/pantry/locations', { name: 'kühlschrank' });
  assert.equal(r.status, 409);
});

test('POST /pantry/locations: legt Ort mit Default-Icon und nächster sort_order an', async () => {
  const r = await call('POST', '/pantry/locations', { name: 'Garage' });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.icon, 'package');
  assert.equal(r.body.data.sort_order, 5);
});

test('PUT /pantry/locations/:id: Umbenennen behält das Icon', async () => {
  const created = await call('POST', '/pantry/locations', { name: 'Speis', icon: 'archive' });
  const r = await call('PUT', `/pantry/locations/${created.body.data.id}`, { name: 'Speisekammer' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.name, 'Speisekammer');
  assert.equal(r.body.data.icon, 'archive');
});

test('DELETE /pantry/locations/:id: Artikel behalten Bestand und werden ortlos', async () => {
  const loc = await call('POST', '/pantry/locations', { name: 'Abstellraum' });
  const locId = loc.body.data.id;
  const item = await call('POST', '/pantry', { name: 'Reis', quantity: 3, unit: 'kg', location_id: locId });
  const itemId = item.body.data.id;

  const r = await call('DELETE', `/pantry/locations/${locId}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.orphaned, 1);

  const row = itemRow(itemId);
  assert.equal(row.location_id, null);  // ON DELETE SET NULL
  assert.equal(row.quantity, 3);        // Bestand unangetastet
});

test('DELETE /pantry/locations/:id: nicht existent → 404, ungültige ID → 400', async () => {
  assert.equal((await call('DELETE', '/pantry/locations/999999')).status, 404);
  assert.equal((await call('DELETE', '/pantry/locations/0')).status, 400);
});

// --------------------------------------------------------------------------
// Artikel: Anlegen und Normalisierung
// --------------------------------------------------------------------------
test('POST /pantry: fehlender Name → 400, nichts angelegt', async () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM pantry_items').get().n;
  const r = await call('POST', '/pantry', { name: '   ' });
  assert.equal(r.status, 400);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pantry_items').get().n, before);
});

test('POST /pantry: ohne Menge → 1 (nicht 0), Default-Einheit pcs', async () => {
  const r = await call('POST', '/pantry', { name: 'Salz' });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.quantity, 1);
  assert.equal(r.body.data.unit, 'pcs');
  assert.equal(r.body.data.expires_on, null);
  assert.equal(r.body.data.created_by, USER);
});

test('POST /pantry: unbekannte Einheit ist seit #2810 ein 400 (sie wurde still zu pcs)', async () => {
  const r = await call('POST', '/pantry', { name: 'Kaffee', unit: 'faesser' });
  assert.equal(r.status, 400);
  assert.deepEqual(r.body.fields, [{ path: 'body/unit', rule: 'enum' }]);
  // Left out, the unit is still the default.
  const without = await call('POST', '/pantry', { name: 'Kaffee' });
  assert.equal(without.status, 201);
  assert.equal(without.body.data.unit, 'pcs');
});

test('POST /pantry: Menge wird auf zwei Nachkommastellen gerundet', async () => {
  const r = await call('POST', '/pantry', { name: 'Öl', quantity: 0.30000000000000004, unit: 'l' });
  assert.equal(r.body.data.quantity, 0.3);
});

test('POST /pantry: negative Menge → 400', async () => {
  const r = await call('POST', '/pantry', { name: 'Negativ', quantity: -5 });
  assert.equal(r.status, 400);
});

test('POST /pantry: Menge über der Obergrenze wird geklemmt', async () => {
  const r = await call('POST', '/pantry', { name: 'Viel', quantity: 5_000_000 });
  assert.equal(r.body.data.quantity, 1_000_000);
});

test('POST /pantry: unbekannter Lagerort → 400', async () => {
  const r = await call('POST', '/pantry', { name: 'Nirgends', location_id: 999999 });
  assert.equal(r.status, 400);
});

test('POST /pantry: ungültige Kategorie → 400', async () => {
  const r = await call('POST', '/pantry', { name: 'Falsch', category: 'Gibt-es-nicht' });
  assert.equal(r.status, 400);
});

test('POST /pantry: ungültiges MHD-Format → 400', async () => {
  const r = await call('POST', '/pantry', { name: 'Datum', expires_on: '12.08.2026' });
  assert.equal(r.status, 400);
});

// --------------------------------------------------------------------------
// GET (Sortierung + Join)
// --------------------------------------------------------------------------
test('GET /pantry: Ortlose ans Ende, Lagerorte in sort_order, Namen NOCASE', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const fridge = db.prepare(`SELECT id FROM pantry_locations WHERE name = 'Kühlschrank'`).get().id;
  const cupboard = db.prepare(`SELECT id FROM pantry_locations WHERE name = 'Vorratsschrank'`).get().id;

  await call('POST', '/pantry', { name: 'ortlos' });
  await call('POST', '/pantry', { name: 'Milch', location_id: fridge });
  await call('POST', '/pantry', { name: 'zucker', location_id: cupboard });
  await call('POST', '/pantry', { name: 'Mehl', location_id: cupboard });

  const r = await call('GET', '/pantry');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.map((i) => i.name), ['Mehl', 'zucker', 'Milch', 'ortlos']);
  assert.equal(r.body.data[0].location_name, 'Vorratsschrank');
  assert.equal(r.body.data[3].location_name, null);
  assert.ok(r.body.locations.length >= 5);
  assert.ok(r.body.categories.length >= 1);

  const errors = validate({ $ref: '#/components/schemas/PantryListResponse' }, r.body);
  assert.equal(errors.length, 0, `GET /pantry entspricht PantryListResponse: ${errors.join('; ')}`);
});

// --------------------------------------------------------------------------
// PUT / PATCH / DELETE
// --------------------------------------------------------------------------
test('PATCH /pantry/:id: Teil-Update rührt andere Felder nicht an', async () => {
  const created = await call('POST', '/pantry', {
    name: 'Butter', quantity: 2, unit: 'pkg', notes: 'im Fach oben', min_quantity: 1,
  });
  const id = created.body.data.id;

  const r = await call('PATCH', `/pantry/${id}`, { quantity: 1.5 });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.quantity, 1.5);
  assert.equal(r.body.data.name, 'Butter');
  assert.equal(r.body.data.unit, 'pkg');
  assert.equal(r.body.data.notes, 'im Fach oben');
  assert.equal(r.body.data.min_quantity, 1);
});

test('PATCH /pantry/:id: leerer Body lässt den Artikel unverändert', async () => {
  const created = await call('POST', '/pantry', { name: 'Unberührt', quantity: 4 });
  const r = await call('PATCH', `/pantry/${created.body.data.id}`, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.data.quantity, 4);
});

test('PUT /pantry/:id: ersetzt alle Felder; weggelassene werden geleert', async () => {
  const created = await call('POST', '/pantry', {
    name: 'Alt', quantity: 9, unit: 'kg', notes: 'Notiz', min_quantity: 2, expires_on: '2026-12-01',
  });
  const id = created.body.data.id;

  const r = await call('PUT', `/pantry/${id}`, { name: 'Neu', quantity: 1, unit: 'l' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.name, 'Neu');
  assert.equal(r.body.data.notes, null);
  // The minimum is the product's since #1448 step 3: a replace without the
  // field no longer clears it (CHANGELOG, Deprecated), and the product "Neu, l"
  // that this move creates takes over the minimum of "Alt, kg" (#2118, point 2).
  assert.equal(r.body.data.min_quantity, 2);
  assert.equal(r.body.data.expires_on, null);
});

test('PUT/PATCH/DELETE /pantry/:id: nicht existent → 404, ID 0 → 400', async () => {
  assert.equal((await call('PUT', '/pantry/999999', { name: 'X' })).status, 404);
  assert.equal((await call('PATCH', '/pantry/999999', { quantity: 1 })).status, 404);
  assert.equal((await call('DELETE', '/pantry/999999')).status, 404);
  assert.equal((await call('DELETE', '/pantry/0')).status, 400);
});

test('DELETE /pantry/:id: 204 und Zeile ist weg', async () => {
  const created = await call('POST', '/pantry', { name: 'Wegwerf' });
  const id = created.body.data.id;
  const r = await call('DELETE', `/pantry/${id}`);
  assert.equal(r.status, 204);
  assert.equal(itemRow(id), undefined);
});

// --------------------------------------------------------------------------
// Einkauf → Vorrat
// --------------------------------------------------------------------------
test('POST /pantry/import-shopping: nur abgehakte Artikel, gleiche Charge addiert', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const list = await call('POST', '/shopping', { name: 'Wocheneinkauf' });
  const listId = list.body.data.id;

  const milk = await call('POST', `/shopping/${listId}/items`, { name: 'Milch' });
  const bread = await call('POST', `/shopping/${listId}/items`, { name: 'Brot' });
  const open = await call('POST', `/shopping/${listId}/items`, { name: 'Nicht gekauft' });
  await call('PATCH', `/shopping/items/${milk.body.data.id}`, { is_checked: 1 });
  await call('PATCH', `/shopping/items/${bread.body.data.id}`, { is_checked: 1 });

  const first = await call('POST', '/pantry/import-shopping', {
    list_id: listId,
    items: [
      { shopping_item_id: milk.body.data.id, quantity: 2, unit: 'l' },
      { shopping_item_id: bread.body.data.id, quantity: 1, unit: 'pcs' },
      { shopping_item_id: open.body.data.id, quantity: 1 },  // nicht abgehakt → übersprungen
    ],
  });
  assert.equal(first.status, 200);
  const { changes: firstChanges, ...firstCounts } = first.body.data;
  assert.deepEqual(firstCounts, { added: 2, merged: 0, skipped: 1 });
  assert.deepEqual(firstChanges.map((c) => c.kind), ['added', 'added']);

  // Zweiter Lauf mit identischer Charge (Name/Einheit/Ort/MHD) addiert auf.
  const second = await call('POST', '/pantry/import-shopping', {
    list_id: listId,
    items: [{ shopping_item_id: milk.body.data.id, quantity: 1, unit: 'l' }],
  });
  const { changes: secondChanges, ...secondCounts } = second.body.data;
  assert.deepEqual(secondCounts, { added: 0, merged: 1, skipped: 0 });
  assert.deepEqual(secondChanges, [{ pantry_item_id: firstChanges[0].pantry_item_id, kind: 'merged', quantity_added: 1, expires_set: false }]);

  const rows = db.prepare(`SELECT quantity FROM pantry_items WHERE name = 'Milch'`).all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].quantity, 3);
});

test('POST /pantry/import-shopping: abweichendes MHD ist eine eigene Charge', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const list = await call('POST', '/shopping', { name: 'Chargen' });
  const listId = list.body.data.id;
  const item = await call('POST', `/shopping/${listId}/items`, { name: 'Joghurt' });
  await call('PATCH', `/shopping/items/${item.body.data.id}`, { is_checked: 1 });

  await call('POST', '/pantry/import-shopping', {
    list_id: listId,
    items: [{ shopping_item_id: item.body.data.id, quantity: 4, unit: 'pcs', expires_on: '2026-08-10' }],
  });
  const second = await call('POST', '/pantry/import-shopping', {
    list_id: listId,
    items: [{ shopping_item_id: item.body.data.id, quantity: 4, unit: 'pcs', expires_on: '2026-08-24' }],
  });
  assert.equal(second.body.data.added, 1);

  const rows = db.prepare(`SELECT expires_on FROM pantry_items WHERE name = 'Joghurt' ORDER BY expires_on`).all();
  assert.deepEqual(rows.map((r) => r.expires_on), ['2026-08-10', '2026-08-24']);
});

// --------------------------------------------------------------------------
// R23 (D3): Zusammenfuehren in bestehende Chargen + Rueckgaengig
//
// Gemessen vor R23 (Critique G3, P1): 6 Dubletten aus 10 uebernommenen
// Artikeln - der Abgleich verlangte Name, Einheit, Ort und MHD exakt gleich.
// --------------------------------------------------------------------------
async function checkedOn(listId, name) {
  const item = await call('POST', `/shopping/${listId}/items`, { name });
  await call('PATCH', `/shopping/items/${item.body.data.id}`, { is_checked: 1 });
  return item.body.data.id;
}
const fridgeId = () => db.prepare("SELECT id FROM pantry_locations WHERE name = 'Kühlschrank'").get().id;
const shelfId = () => db.prepare("SELECT id FROM pantry_locations WHERE name = 'Vorratsschrank'").get().id;

test('D3 import-shopping: g/kg und ml/l rechnen in die Einheit der Charge, Name normalisiert', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const flour = await call('POST', '/pantry', { name: 'Mehl', quantity: 1, unit: 'kg', location_id: shelfId() });
  const milk = await call('POST', '/pantry', { name: 'Hafermilch', quantity: 1, unit: 'l', location_id: fridgeId() });
  const list = (await call('POST', '/shopping', { name: 'D3-Einheiten' })).body.data.id;
  const a = await checkedOn(list, ' mehl ');
  const b = await checkedOn(list, 'HAFERMILCH');

  const r = await call('POST', '/pantry/import-shopping', {
    list_id: list,
    items: [
      { shopping_item_id: a, quantity: 500, unit: 'g', location_id: shelfId() },
      { shopping_item_id: b, quantity: 500, unit: 'ml', location_id: fridgeId() },
    ],
  });
  assert.equal(r.body.data.merged, 2);
  assert.equal(r.body.data.added, 0);
  assert.equal(itemRow(flour.body.data.id).quantity, 1.5, '500 g zu 1 kg = 1,5 kg');
  assert.equal(itemRow(milk.body.data.id).quantity, 1.5);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM pantry_items').get().n, 2, 'keine Dublette');
});

test('D3 import-shopping: anderer Ort oder unvertraegliche Einheit ist eine eigene Zeile', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  await call('POST', '/pantry', { name: 'Tomaten', quantity: 2, unit: 'can', location_id: shelfId() });
  const list = (await call('POST', '/shopping', { name: 'D3-Getrennt' })).body.data.id;
  const a = await checkedOn(list, 'Tomaten');
  const b = await checkedOn(list, 'Tomaten');
  const r = await call('POST', '/pantry/import-shopping', {
    list_id: list,
    items: [
      { shopping_item_id: a, quantity: 500, unit: 'g', location_id: shelfId() }, // Dose vs. Gramm
      { shopping_item_id: b, quantity: 1, unit: 'can', location_id: fridgeId() }, // anderer Ort
    ],
  });
  assert.equal(r.body.data.added, 2);
  assert.equal(r.body.data.merged, 0);
});

test('D3 import-shopping: MHD gleich oder eins leer fuehrt zusammen, zwei verschiedene nicht', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const butter = await call('POST', '/pantry', { name: 'Butter', quantity: 1, unit: 'pcs', location_id: fridgeId() });
  const list = (await call('POST', '/shopping', { name: 'D3-MHD' })).body.data.id;
  const a = await checkedOn(list, 'Butter');
  const r = await call('POST', '/pantry/import-shopping', {
    list_id: list, items: [{ shopping_item_id: a, quantity: 1, unit: 'pcs', location_id: fridgeId(), expires_on: '2027-05-01' }],
  });
  assert.equal(r.body.data.merged, 1);
  assert.equal(itemRow(butter.body.data.id).expires_on, '2027-05-01', 'das gesetzte MHD gilt');
  assert.equal(r.body.data.changes[0].expires_set, true);

  const b = await checkedOn(list, 'Butter');
  const r2 = await call('POST', '/pantry/import-shopping', {
    list_id: list, items: [{ shopping_item_id: b, quantity: 1, unit: 'pcs', location_id: fridgeId(), expires_on: '2027-06-01' }],
  });
  assert.equal(r2.body.data.added, 1, 'ein anderes MHD ist eine neue Charge');
});

test('D3 import-shopping/undo: stellt den Vorrat genau wieder her', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const rice = await call('POST', '/pantry', { name: 'Reis', quantity: 1, unit: 'kg', location_id: shelfId() });
  const before = db.prepare('SELECT id, name, quantity, unit, location_id, expires_on FROM pantry_items ORDER BY id').all();
  const list = (await call('POST', '/shopping', { name: 'D3-Undo' })).body.data.id;
  const a = await checkedOn(list, 'Reis');
  const b = await checkedOn(list, 'Linsen');
  const r = await call('POST', '/pantry/import-shopping', {
    list_id: list,
    items: [
      { shopping_item_id: a, quantity: 250, unit: 'g', location_id: shelfId(), expires_on: '2027-09-01' },
      { shopping_item_id: b, quantity: 2, unit: 'pkg', location_id: shelfId() },
    ],
  });
  assert.equal(r.body.data.merged, 1);
  assert.equal(r.body.data.added, 1);
  assert.equal(itemRow(rice.body.data.id).quantity, 1.25);

  // Im Undo-Fenster nimmt jemand 0,25 kg heraus - das bleibt nach der Ruecknahme.
  await call('PATCH', `/pantry/${rice.body.data.id}`, { quantity: 1 });
  const undo = await call('POST', '/pantry/import-shopping/undo', { changes: r.body.data.changes });
  assert.equal(undo.status, 200);
  assert.deepEqual(undo.body.data, { removed: 1, reduced: 1 });
  const after = db.prepare('SELECT id, name, quantity, unit, location_id, expires_on FROM pantry_items ORDER BY id').all();
  assert.deepEqual(after, [{ ...before[0], quantity: 0.75 }],
    'Linsen weg, Reis um genau seinen Zuwachs verringert, das erst gesetzte MHD wieder leer');

  const added = r.body.data.changes.filter((c) => c.kind === 'added');
  const again = await call('POST', '/pantry/import-shopping/undo', { changes: added });
  assert.deepEqual(again.body.data, { removed: 0, reduced: 0 }, 'eine geloeschte Charge wird still uebergangen');
  // Entries that are not the server's own shape were skipped silently; since #2810 they are a 400.
  const junk = await call('POST', '/pantry/import-shopping/undo', { changes: [{ pantry_item_id: 'x', kind: 'added' }, { kind: 'nope' }] });
  assert.equal(junk.status, 400);
  assert.deepEqual(junk.body.fields, [{ path: 'body/changes/0/pantry_item_id', rule: 'type' }]);
});

test('POST /pantry/import-shopping: räumt die Einkaufsliste bewusst NICHT ab', async () => {
  const list = await call('POST', '/shopping', { name: 'Bleibt stehen' });
  const listId = list.body.data.id;
  const item = await call('POST', `/shopping/${listId}/items`, { name: 'Nudeln' });
  await call('PATCH', `/shopping/items/${item.body.data.id}`, { is_checked: 1 });

  await call('POST', '/pantry/import-shopping', {
    list_id: listId,
    items: [{ shopping_item_id: item.body.data.id, quantity: 1 }],
  });

  // Das Aufräumen ist ein getrennter Aufruf des Clients (Scope-Trennung).
  const still = db.prepare('SELECT COUNT(*) AS n FROM shopping_items WHERE list_id = ?').get(listId).n;
  assert.equal(still, 1);
});

test('POST /pantry/import-shopping: unbekannte Liste → 404, leere Auswahl → Nullbilanz', async () => {
  assert.equal((await call('POST', '/pantry/import-shopping', { list_id: 999999, items: [] })).status, 404);
  const list = await call('POST', '/shopping', { name: 'Leer' });
  const r = await call('POST', '/pantry/import-shopping', { list_id: list.body.data.id, items: [] });
  assert.deepEqual(r.body.data, { added: 0, merged: 0, skipped: 0, changes: [] });
});

test('#1630 import-shopping: target_item_id bucht direkt in eine anders benannte Zeile (auch anderer Ort/MHD)', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const target = await call('POST', '/pantry', {
    name: 'Bio Vollmilch 3,5%',
    quantity: 1,
    unit: 'l',
    location_id: fridgeId(),
  });
  const targetId = target.body.data.id;
  const list = (await call('POST', '/shopping', { name: 'TargetRow' })).body.data.id;
  const shopItemId = await checkedOn(list, 'Milch');

  const r = await call('POST', '/pantry/import-shopping', {
    list_id: list,
    items: [{
      shopping_item_id: shopItemId,
      quantity: 2,
      unit: 'l',
      target_item_id: targetId,
      location_id: shelfId(),
      expires_on: '2027-10-01',
    }],
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.added, 0);
  assert.equal(r.body.data.merged, 1);
  assert.deepEqual(r.body.data.changes, [
    { pantry_item_id: targetId, kind: 'merged', quantity_added: 2, expires_set: true },
  ]);
  const updated = itemRow(targetId);
  assert.equal(updated.name, 'Bio Vollmilch 3,5%');
  assert.equal(updated.quantity, 3);
  assert.equal(updated.unit, 'l');
  assert.equal(updated.location_id, fridgeId(), 'target row keeps its own location');
  assert.equal(updated.expires_on, '2027-10-01');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shopping_items WHERE id = ?').get(shopItemId).n, 1,
    'pantry route must not touch shopping items');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pantry_items').get().n, 1);

  const undo = await call('POST', '/pantry/import-shopping/undo', { changes: r.body.data.changes });
  assert.equal(undo.status, 200);
  assert.equal(itemRow(targetId).quantity, 1);
  assert.equal(itemRow(targetId).expires_on, null);
});

test('#1630 import-shopping: target_item_id weist abweichende Einheit mit 400 ab (keine Umrechnung)', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const flour = await call('POST', '/pantry', { name: 'Mehl Type 405', quantity: 1, unit: 'kg', location_id: shelfId() });
  const milk = await call('POST', '/pantry', { name: 'Hafermilch', quantity: 1, unit: 'l', location_id: fridgeId() });
  const list = (await call('POST', '/shopping', { name: 'Mismatch' })).body.data.id;
  const goodItem = await checkedOn(list, 'Mehl');
  const badItem = await checkedOn(list, 'Hafermilch');

  // Even convertible units (ml vs l, g vs kg) MUST be rejected with 400 when target_item_id is used.
  const r = await call('POST', '/pantry/import-shopping', {
    list_id: list,
    items: [
      { shopping_item_id: goodItem, quantity: 1, unit: 'kg', target_item_id: flour.body.data.id },
      { shopping_item_id: badItem, quantity: 500, unit: 'ml', target_item_id: milk.body.data.id },
    ],
  });
  assert.equal(r.status, 400);
  assert.equal(r.body.reason, 'pantry_unit_mismatch');
  assert.equal(itemRow(flour.body.data.id).quantity, 1, 'no partial write when a later row mismatches');
  assert.equal(itemRow(milk.body.data.id).quantity, 1, 'no arithmetic or conversion on target row');

  // Non-convertible unit mismatch also returns 400.
  const r2 = await call('POST', '/pantry/import-shopping', {
    list_id: list,
    items: [{ shopping_item_id: goodItem, quantity: 2, unit: 'pcs', target_item_id: flour.body.data.id }],
  });
  assert.equal(r2.status, 400);
  assert.equal(r2.body.reason, 'pantry_unit_mismatch');
});

test('#1630 import-shopping: unbekannte target_item_id → 400, create_new erzwingt neue Zeile, Kombination → 400', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const existing = await call('POST', '/pantry', { name: 'Zucker', quantity: 1, unit: 'kg', location_id: shelfId() });
  const list = (await call('POST', '/shopping', { name: 'CreateNew' })).body.data.id;
  const shopItem = await checkedOn(list, 'Zucker');

  const missing = await call('POST', '/pantry/import-shopping', {
    list_id: list,
    items: [{ shopping_item_id: shopItem, quantity: 1, unit: 'kg', target_item_id: 999999 }],
  });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.reason, 'pantry_target_not_found');

  const conflict = await call('POST', '/pantry/import-shopping', {
    list_id: list,
    items: [{ shopping_item_id: shopItem, quantity: 1, unit: 'kg', target_item_id: existing.body.data.id, create_new: true }],
  });
  assert.equal(conflict.status, 400);
  assert.equal(conflict.body.reason, 'pantry_target_conflict');

  const created = await call('POST', '/pantry/import-shopping', {
    list_id: list,
    items: [{ shopping_item_id: shopItem, quantity: 1, unit: 'kg', location_id: shelfId(), create_new: true }],
  });
  assert.equal(created.status, 200);
  assert.equal(created.body.data.added, 1);
  assert.equal(created.body.data.merged, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pantry_items').get().n, 2, 'create_new creates a separate row');
  assert.equal(itemRow(existing.body.data.id).quantity, 1, 'existing row untouched');
});

// --------------------------------------------------------------------------
// Vorrat → Einkauf
// --------------------------------------------------------------------------
test('POST /shopping/:listId/import-pantry: übernimmt Name und Kategorie, Menge als Freitext', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const list = await call('POST', '/shopping', { name: 'Nachschub' });
  const listId = list.body.data.id;

  const flour = await call('POST', '/pantry', { name: 'Mehl', quantity: 0, unit: 'kg', category: 'Backwaren', min_quantity: 2 });
  const r = await call('POST', `/shopping/${listId}/import-pantry`, {
    items: [{ pantry_item_id: flour.body.data.id, quantity: '2 kg' }],
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.added, 1);
  assert.equal(r.body.data.skipped, 0);

  const row = db.prepare('SELECT id, name, quantity, category FROM shopping_items WHERE list_id = ?').get(listId);
  assert.deepEqual(
    { name: row.name, quantity: row.quantity, category: row.category },
    { name: 'Mehl', quantity: '2 kg', category: 'Backwaren' },
  );
  // added_ids traegt das Undo im Client (Critique 2026-07-30): es muss die
  // tatsaechlich erzeugte Zeile benennen, nicht nur deren Anzahl - sonst loescht
  // das Zuruecknehmen die falschen Artikel.
  assert.deepEqual(r.body.data.added_ids, [row.id]);
});

test('POST /shopping/:listId/import-pantry: gleicher Name unabgehakt → übersprungen statt dupliziert', async () => {
  const list = await call('POST', '/shopping', { name: 'Dublette' });
  const listId = list.body.data.id;
  await call('POST', `/shopping/${listId}/items`, { name: 'Zucker' });

  const sugar = await call('POST', '/pantry', { name: 'zucker', quantity: 0 });
  const r = await call('POST', `/shopping/${listId}/import-pantry`, {
    items: [{ pantry_item_id: sugar.body.data.id }],
  });
  assert.deepEqual(r.body.data, { added: 0, skipped: 1, added_ids: [] });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shopping_items WHERE list_id = ?').get(listId).n, 1);
});

// R23 (D2): die Regel der ganzen Kueche statt SQLites NOCASE, das nur ASCII
// kennt - "Öl" auf der Liste und "öl" im Vorrat waren zwei Artikel.
test('POST /shopping/:listId/import-pantry: "Öl" deckt "öl" (D2)', async () => {
  const list = await call('POST', '/shopping', { name: 'Unicode-Dublette' });
  const listId = list.body.data.id;
  await call('POST', `/shopping/${listId}/items`, { name: 'Öl' });
  const oil = await call('POST', '/pantry', { name: 'öl', quantity: 0 });
  const r = await call('POST', `/shopping/${listId}/import-pantry`, { items: [{ pantry_item_id: oil.body.data.id }] });
  assert.deepEqual(r.body.data, { added: 0, skipped: 1, added_ids: [] });
});

test('POST /shopping/:listId/import-pantry: unbekannter Vorratsartikel → skipped, unbekannte Liste → 404', async () => {
  const list = await call('POST', '/shopping', { name: 'Unbekannt' });
  const r = await call('POST', `/shopping/${list.body.data.id}/import-pantry`, {
    items: [{ pantry_item_id: 999999 }],
  });
  assert.deepEqual(r.body.data, { added: 0, skipped: 1, added_ids: [] });
  assert.equal((await call('POST', '/shopping/999999/import-pantry', { items: [] })).status, 404);
});

// Das Undo des Warenkorbs nimmt genau den Uebertrag zurueck und nichts sonst.
test('import-pantry: added_ids erlauben ein exaktes Zuruecknehmen', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const list = await call('POST', '/shopping', { name: 'Undo' });
  const listId = list.body.data.id;
  // Ein Fremdartikel, den das Undo nicht anfassen darf.
  await call('POST', `/shopping/${listId}/items`, { name: 'Bleibt drin' });

  const a = await call('POST', '/pantry', { name: 'Reis', quantity: 0, min_quantity: 1 });
  const bItem = await call('POST', '/pantry', { name: 'Linsen', quantity: 0, min_quantity: 1 });
  const r = await call('POST', `/shopping/${listId}/import-pantry`, {
    items: [{ pantry_item_id: a.body.data.id }, { pantry_item_id: bItem.body.data.id }],
  });
  assert.equal(r.body.data.added, 2);
  assert.equal(r.body.data.added_ids.length, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shopping_items WHERE list_id = ?').get(listId).n, 3);

  const undo = await call('POST', '/shopping/items/undo-transfer', { ids: r.body.data.added_ids });
  assert.equal(undo.status, 200);
  assert.equal(undo.body.data.removed, 2);
  const rest = db.prepare('SELECT name FROM shopping_items WHERE list_id = ?').all(listId);
  assert.deepEqual(rest.map((x) => x.name), ['Bleibt drin']);
});

// Ein Undo, das an einem inzwischen von Hand geloeschten Artikel scheitert, waere
// die schlechtere Antwort: `removed` sagt, was tatsaechlich zurueckging.
test('undo-transfer: unbekannte IDs werden uebergangen, leerer Body ist kein Fehler', async () => {
  const empty = await call('POST', '/shopping/items/undo-transfer', {});
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body.data, { removed: 0, restored: 0 });

  const list = await call('POST', '/shopping', { name: 'Teilweise' });
  const added = await call('POST', `/shopping/${list.body.data.id}/items`, { name: 'Butter' });
  // `'x'` stand hier bis #2810 mit drin; das Schema weist ihn jetzt ab.
  const r = await call('POST', '/shopping/items/undo-transfer', { ids: [added.body.data.id, 999999] });
  assert.equal(r.body.data.removed, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shopping_items WHERE list_id = ?').get(list.body.data.id).n, 0);
});

// --------------------------------------------------------------------------
// Products in GET /pantry and the handover of a product without batches (#1448, step 2)
// --------------------------------------------------------------------------
test('GET /pantry: products names every household product with its batch count, also the one without batches', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  db.prepare('DELETE FROM pantry_products').run();
  const cellar = db.prepare("SELECT id FROM pantry_locations WHERE name = 'Keller'").get().id;
  const fridge = db.prepare("SELECT id FROM pantry_locations WHERE name = 'Kühlschrank'").get().id;
  await call('POST', '/pantry', { name: 'Milch', quantity: 2, unit: 'l', location_id: cellar, category: 'Milchprodukte' });
  await call('POST', '/pantry', { name: 'milch ', quantity: 1, unit: 'l', location_id: fridge, category: 'Milchprodukte' });
  const tooth = await call('POST', '/pantry', { name: 'Zahnpasta', quantity: 1, category: 'Drogerie' });
  await call('DELETE', `/pantry/${tooth.body.data.id}`);

  const r = await call('GET', '/pantry');
  assert.equal(r.status, 200);
  // Additive: the batches, places and categories are still there.
  assert.equal(r.body.data.length, 2);
  assert.ok(Array.isArray(r.body.locations) && Array.isArray(r.body.categories));
  assert.deepEqual(
    r.body.products.map(({ name, unit, category, batch_count }) => ({ name, unit, category, batch_count })),
    [
      { name: 'Milch', unit: 'l', category: 'Milchprodukte', batch_count: 2 },
      { name: 'Zahnpasta', unit: 'pcs', category: 'Drogerie', batch_count: 0 },
    ],
  );
  const milk = r.body.products.find((p) => p.name === 'Milch');
  assert.ok(r.body.data.every((i) => i.product_id === milk.id), 'both batches point at the product listed');
});

test('import-pantry: a product goes over by pantry_product_id, with its name, category and the shortfall sent', async () => {
  const list = await call('POST', '/shopping', { name: 'Drogerie' });
  const listId = list.body.data.id;
  const tooth = db.prepare("SELECT id FROM pantry_products WHERE name = 'Zahnpasta'").get();
  const r = await call('POST', `/shopping/${listId}/import-pantry`, {
    // The shortfall to the product's minimum, as display text (#1448, step 3).
    items: [{ pantry_product_id: tooth.id, quantity: '3 pcs' }, { pantry_product_id: 999999 }],
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.added, 1);
  assert.equal(r.body.data.skipped, 1, 'an unknown product is skipped like an unknown batch');
  const row = db.prepare('SELECT id, name, quantity, category FROM shopping_items WHERE list_id = ?').get(listId);
  assert.deepEqual({ name: row.name, quantity: row.quantity, category: row.category },
    { name: 'Zahnpasta', quantity: '3 pcs', category: 'Drogerie' });
  assert.deepEqual(r.body.data.added_ids, [row.id]);

  // Without a quantity (a product without a minimum) it goes over without one.
  const plain = await call('POST', '/shopping', { name: 'Drogerie 2' });
  await call('POST', `/shopping/${plain.body.data.id}/import-pantry`, { items: [{ pantry_product_id: tooth.id }] });
  assert.equal(db.prepare('SELECT quantity FROM shopping_items WHERE list_id = ?').get(plain.body.data.id).quantity, null);

  // Same name unchecked on the list: skipped, as for a batch.
  const again = await call('POST', `/shopping/${listId}/import-pantry`, { items: [{ pantry_product_id: tooth.id }] });
  assert.deepEqual(again.body.data, { added: 0, skipped: 1, added_ids: [] });

  // pantry_item_id wins when both are sent: a batch entry keeps meaning the batch.
  const milkBatch = db.prepare("SELECT id FROM pantry_items WHERE location_id IS NOT NULL ORDER BY id LIMIT 1").get();
  const both = await call('POST', `/shopping/${listId}/import-pantry`, {
    items: [{ pantry_item_id: milkBatch.id, pantry_product_id: tooth.id, quantity: '1 l' }],
  });
  assert.equal(both.body.data.added, 1);
  assert.equal(db.prepare('SELECT quantity FROM shopping_items WHERE id = ?').get(both.body.data.added_ids[0]).quantity, '1 l');
  assert.equal(db.prepare('SELECT name FROM shopping_items WHERE id = ?').get(both.body.data.added_ids[0]).name, 'Milch');
});

// --------------------------------------------------------------------------
// Deleting a product without batches (#1448, brought forward from step 5;
// review of #2085, point 1)
// --------------------------------------------------------------------------
const productRow = (id) => db.prepare('SELECT id FROM pantry_products WHERE id = ?').get(id);
const batchesOf = (id) => db.prepare('SELECT COUNT(*) AS n FROM pantry_items WHERE product_id = ?').get(id).n;

test('DELETE /pantry/products/:id: a product without batches goes, 204', async () => {
  const made = await call('POST', '/pantry', { name: 'Seife', quantity: 1 });
  const productId = made.body.data.product_id;
  await call('DELETE', `/pantry/${made.body.data.id}`);
  assert.ok(productRow(productId), 'the product outlives its last batch');

  const r = await call('DELETE', `/pantry/products/${productId}`);
  assert.equal(r.status, 204);
  assert.equal(productRow(productId), undefined, 'the product is gone');
  const list = await call('GET', '/pantry');
  assert.equal(list.body.products.some((p) => p.id === productId), false, 'and no longer listed');

  // Gone already: 404; not an id: 400.
  assert.equal((await call('DELETE', `/pantry/products/${productId}`)).status, 404);
  assert.equal((await call('DELETE', '/pantry/products/0')).status, 400);
  assert.equal((await call('DELETE', '/pantry/products/abc')).status, 400);
});

test('DELETE /pantry/products/:id: a product with batches is refused with 409 and a reason, nothing is deleted', async () => {
  const first = await call('POST', '/pantry', { name: 'Linsen', quantity: 2, unit: 'kg' });
  await call('POST', '/pantry', { name: 'linsen', quantity: 1, unit: 'kg', expires_on: '2027-01-01' });
  const productId = first.body.data.product_id;
  assert.equal(batchesOf(productId), 2);

  const r = await call('DELETE', `/pantry/products/${productId}`);
  assert.equal(r.status, 409);
  assert.equal(r.body.reason, 'pantry_product_has_batches', 'a stable reason for the client');
  assert.equal(r.body.count, 2);
  assert.ok(productRow(productId), 'the product stays');
  assert.equal(batchesOf(productId), 2, 'the ON DELETE CASCADE never takes the stock with it');
});

test('DELETE /pantry/products/:id: behind the pantry write permission, like the delete of a batch', async () => {
  const { sessionModuleAccessRequirement, tokenAccessRequirement } = await import('../server/scopes.js');
  const { moduleAccessVerdict, MODULE_ACCESS_READ_ONLY, MODULE_ACCESS_DENIED } = await import('../server/authorize/index.ts');
  // Both gates in server/index.js ask these two functions, at the path below /api/v1.
  for (const ask of [sessionModuleAccessRequirement, tokenAccessRequirement]) {
    assert.deepEqual(ask('/pantry/products/5', 'DELETE'), ask('/pantry/5', 'DELETE'), 'the same requirement as a batch');
    assert.deepEqual(ask('/pantry/products/5', 'DELETE'), { moduleKey: 'pantry', access: 'write' });
  }

  // The session gate of server/index.js in front of the real router.
  let level = 'read';
  const gated = express();
  gated.use((req, res, next) => {
    req.authUserId = USER;
    req.session = { userId: USER, role: 'member' };
    const { moduleKey, access } = sessionModuleAccessRequirement(req.path, req.method);
    const verdict = moduleAccessVerdict({ pantry: level }, moduleKey, access);
    if (verdict === MODULE_ACCESS_DENIED) return res.status(403).json({ code: 403, reason: 'module_access_denied' });
    if (verdict === MODULE_ACCESS_READ_ONLY) return res.status(403).json({ code: 403, reason: 'module_read_only' });
    return next();
  });
  // Behind the gate the router sits at its real prefix (#2810).
  gated.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => { req.url = `/api/v1${req.url}`; next(); });
  gated.use('/api/v1/pantry', pantryRouter);
  const gatedServer = gated.listen(0, '127.0.0.1');
  await new Promise((r) => gatedServer.on('listening', r));
  try {
    const made = await call('POST', '/pantry', { name: 'Kerzen', quantity: 1 });
    const productId = made.body.data.product_id;
    await call('DELETE', `/pantry/${made.body.data.id}`);
    const url = `http://127.0.0.1:${gatedServer.address().port}/pantry/products/${productId}`;

    let r = await fetch(url, { method: 'DELETE' });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).reason, 'module_read_only');
    assert.ok(productRow(productId), 'pantry: read deletes nothing');

    level = 'none';
    r = await fetch(url, { method: 'DELETE' });
    assert.equal(r.status, 403);
    assert.ok(productRow(productId));

    level = 'write';
    r = await fetch(url, { method: 'DELETE' });
    assert.equal(r.status, 204, 'with write access it goes');
    assert.equal(productRow(productId), undefined);
  } finally {
    gatedServer.close();
  }
});

// --------------------------------------------------------------------------
// The minimum on the product (#1448, step 3)
// --------------------------------------------------------------------------
const productMin = (itemId) => db.prepare(
  'SELECT pp.min_quantity AS m FROM pantry_items pi JOIN pantry_products pp ON pp.id = pi.product_id WHERE pi.id = ?',
).get(itemId).m;
const batchColumn = (itemId) => db.prepare('SELECT min_quantity AS m FROM pantry_items WHERE id = ?').get(itemId).m;

test('GET /pantry: products carry their minimum and total; every batch returns the minimum of its product', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  db.prepare('DELETE FROM pantry_products').run();
  const a = await call('POST', '/pantry', { name: 'Milch', quantity: 1, unit: 'l', min_quantity: 5 });
  const b = await call('POST', '/pantry', { name: 'Milch', quantity: 1, unit: 'l' });
  const c = await call('POST', '/pantry', { name: 'Milch', quantity: 2.25, unit: 'l' });
  const soap = await call('POST', '/pantry', { name: 'Seife', quantity: 1, min_quantity: 2 });
  await call('DELETE', `/pantry/${soap.body.data.id}`);

  const r = await call('GET', '/pantry');
  const milk = r.body.products.find((p) => p.name === 'Milch');
  assert.deepEqual({ min: milk.min_quantity, total: milk.total_quantity, batches: milk.batch_count }, { min: 5, total: 4.25, batches: 3 });
  const empty = r.body.products.find((p) => p.name === 'Seife');
  assert.deepEqual({ min: empty.min_quantity, total: empty.total_quantity }, { min: 2, total: 0 }, 'a product outlives its batches with its minimum');
  for (const item of r.body.data) assert.equal(item.min_quantity, 5, `batch ${item.id} returns the minimum of its product`);
  assert.equal(batchColumn(b.body.data.id), null, 'the batch column is not what is read');
  assert.equal(b.body.data.min_quantity, 5, 'POST answers with the mirrored value too');

  const one = await call('PATCH', `/pantry/${c.body.data.id}`, { quantity: 2 });
  assert.equal(one.body.data.min_quantity, 5, 'PATCH answers with the mirrored value');
  assert.equal(a.body.data.min_quantity, 5);
});

test('write-through: min_quantity on a batch sets the minimum of its product, for every batch of it', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  db.prepare('DELETE FROM pantry_products').run();
  const a = (await call('POST', '/pantry', { name: 'Reis', quantity: 1, unit: 'kg', min_quantity: 2 })).body.data;
  const b = (await call('POST', '/pantry', { name: 'Reis', quantity: 1, unit: 'kg' })).body.data;
  assert.equal(productMin(a.id), 2);

  // A create without a number leaves the minimum of the product alone: null, '' or missing.
  await call('POST', '/pantry', { name: 'reis', quantity: 1, unit: 'kg', min_quantity: null });
  // '' is no number since #2810: refused, and it changes nothing either.
  const empty = await call('POST', '/pantry', { name: 'Reis', quantity: 1, unit: 'kg', min_quantity: '' });
  assert.equal(empty.status, 400);
  assert.equal(productMin(a.id), 2, 'a new batch does not clear the minimum of its product');
  // ... a number sets it.
  await call('POST', '/pantry', { name: 'Reis', quantity: 1, unit: 'kg', min_quantity: 3 });
  assert.equal(productMin(a.id), 3);

  // PATCH with the field on one batch: the product, so the other batch reads it too.
  await call('PATCH', `/pantry/${b.id}`, { min_quantity: 4 });
  assert.equal(productMin(a.id), 4);
  assert.equal((await call('GET', '/pantry')).body.data.find((i) => i.id === a.id).min_quantity, 4);
  assert.equal(batchColumn(b.id), 4, 'the batch column is still written, for the way back');

  // PUT without the field (an older client, the dialog without a change) leaves it.
  await call('PUT', `/pantry/${a.id}`, { name: 'Reis', quantity: 1, unit: 'kg' });
  assert.equal(productMin(a.id), 4, 'a full update without min_quantity does not clear the minimum');
  // PUT with null clears it, for all batches.
  await call('PUT', `/pantry/${a.id}`, { name: 'Reis', quantity: 1, unit: 'kg', min_quantity: null });
  assert.equal(productMin(a.id), null);
  // A negative one is refused and changes nothing; PATCH with '' clears.
  await call('PATCH', `/pantry/${b.id}`, { min_quantity: 1 });
  const bad = await call('PATCH', `/pantry/${b.id}`, { min_quantity: -1 });
  assert.equal(bad.status, 400);
  assert.equal(productMin(a.id), 1);
  // null clears (the documented form); '' is a 400 since #2810.
  assert.equal((await call('PATCH', `/pantry/${b.id}`, { min_quantity: '' })).status, 400);
  assert.equal(productMin(a.id), 1);
  await call('PATCH', `/pantry/${b.id}`, { min_quantity: null });
  assert.equal(productMin(a.id), null);
  // The stepper (quantity only) never touches it.
  await call('PATCH', `/pantry/${b.id}`, { min_quantity: 2 });
  await call('PATCH', `/pantry/${b.id}`, { quantity: 7 });
  assert.equal(productMin(a.id), 2);
});

test('write-through after a rename: the minimum goes to the product the batch moved to, the old one keeps its own', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  db.prepare('DELETE FROM pantry_products').run();
  const milk = (await call('POST', '/pantry', { name: 'Milch', quantity: 1, unit: 'l', min_quantity: 2 })).body.data;
  const oat = (await call('POST', '/pantry', { name: 'Hafermilch', quantity: 1, unit: 'l', min_quantity: 3 })).body.data;
  const extra = (await call('POST', '/pantry', { name: 'Milch', quantity: 1, unit: 'l' })).body.data;

  // Renamed without the field: it joins oat milk, and both minimums stay.
  await call('PUT', `/pantry/${extra.id}`, { name: 'Hafermilch', quantity: 1, unit: 'l' });
  assert.equal(productMin(extra.id), 3, 'oat milk keeps its minimum');
  assert.equal(productMin(milk.id), 2, 'milk keeps its minimum');
  // Renamed with the field: it sets the minimum of the product it joins.
  await call('PUT', `/pantry/${extra.id}`, { name: 'Milch', quantity: 1, unit: 'l', min_quantity: 6 });
  assert.equal(productMin(milk.id), 6);
  assert.equal(productMin(oat.id), 3);
});

test('#2118: a move takes the minimum along: a product it creates takes it over, the product it leaves empty keeps none', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  db.prepare('DELETE FROM pantry_products').run();
  const productOf = (/** @type {number} */ id) => db.prepare('SELECT product_id FROM pantry_items WHERE id = ?').get(id).product_id;
  const milk = (await call('POST', '/pantry', { name: 'Milch', quantity: 3, unit: 'l', min_quantity: 2 })).body.data;
  const from = milk.product_id;

  // PUT without the field (the dialog sends it only when changed): the new
  // product "Vollmilch" takes over 2; Milch, left without batches, keeps none.
  const put = await call('PUT', `/pantry/${milk.id}`, { name: 'Vollmilch', quantity: 3, unit: 'l' });
  assert.equal(put.status, 200);
  assert.notEqual(productOf(milk.id), from, 'the batch moved to a new product');
  assert.equal(productMin(milk.id), 2, 'Vollmilch has the minimum of Milch');
  assert.equal(put.body.data.min_quantity, 2, 'and the API mirror says so');
  assert.equal(db.prepare('SELECT min_quantity AS m FROM pantry_products WHERE id = ?').get(from).m, null,
    'Milch, left with 0 batches, keeps no minimum (decided in review); it can still be deleted (#2085)');

  // PATCH of the unit moves it again, into a product created by that move: 2 again.
  const whole = productOf(milk.id);
  await call('PATCH', `/pantry/${milk.id}`, { unit: 'ml' });
  assert.equal(productMin(milk.id), 2);
  assert.equal(db.prepare('SELECT min_quantity AS m FROM pantry_products WHERE id = ?').get(whole).m, null,
    'Vollmilch in l, left empty, keeps none');

  // A move that names the field: the field wins, in the same transaction.
  await call('PUT', `/pantry/${milk.id}`, { name: 'Bio-Vollmilch', quantity: 3, unit: 'ml', min_quantity: 4 });
  assert.equal(productMin(milk.id), 4);
  await call('PATCH', `/pantry/${milk.id}`, { name: 'Landmilch', min_quantity: null });
  assert.equal(productMin(milk.id), null, 'null clears, also on a move');

  // A product without a minimum hands on none.
  await call('PATCH', `/pantry/${milk.id}`, { name: 'Heumilch' });
  assert.equal(productMin(milk.id), null);
});

// #1909: der Lagerort-Verwalter zeigte den englischen Text des Servers. Die
// Faelle, die er erreicht, nennen ihren Grund.
test('Lagerorte nennen "gibt es schon", "gibt es nicht mehr" und "letzter Ort" (#1909)', async () => {
  const dup = await call('POST', '/pantry/locations', { name: 'kühlschrank' });
  assert.deepEqual([dup.status, dup.body?.reason], [409, 'pantry_location_exists']);
  const a = await call('POST', '/pantry/locations', { name: 'Dachboden' });
  const renamed = await call('PUT', `/pantry/locations/${a.body.data.id}`, { name: 'kühlschrank' });
  assert.deepEqual([renamed.status, renamed.body?.reason], [409, 'pantry_location_exists']);
  for (const [method, body] of [['PUT', { name: 'X' }], ['DELETE', null]]) {
    const r = await call(method, '/pantry/locations/999999', body);
    assert.deepEqual([r.status, r.body?.reason], [404, 'pantry_location_not_found'], method);
  }
  const ids = db.prepare('SELECT id FROM pantry_locations ORDER BY id').all().map((row) => row.id);
  for (const id of ids.slice(1)) assert.equal((await call('DELETE', `/pantry/locations/${id}`)).status, 200);
  const last = await call('DELETE', `/pantry/locations/${ids[0]}`);
  assert.deepEqual([last.status, last.body?.reason], [400, 'pantry_location_last']);
});

test('POST/PATCH /pantry: Tube, Rolle, Karton und Portion werden gespeichert, nicht zu Stueck (#2607)', async () => {
  for (const unit of ['tube', 'roll', 'box', 'portion']) {
    const made = await call('POST', '/pantry', { name: `Einheit ${unit}`, quantity: 2, unit });
    assert.equal(made.status, 201, `${unit}: ${JSON.stringify(made.body)}`);
    assert.equal(made.body.data.unit, unit);
  }
  const roll = await call('POST', '/pantry', { name: 'Klopapier 2607', quantity: 4, unit: 'pcs' });
  const moved = await call('PATCH', `/pantry/${roll.body.data.id}`, { unit: 'roll' });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.data.unit, 'roll');
});

// --------------------------------------------------------------------------
// #1891: take an amount - the server subtracts
// --------------------------------------------------------------------------
const { sessionModuleAccessRequirement, tokenAccessRequirement, tokenAllows } = await import('../server/scopes.js');
const { moduleAccessVerdict, MODULE_ACCESS_READ_ONLY } = await import('../server/authorize/index.ts');

async function butter(quantity = 250, extra = {}) {
  return (await call('POST', '/pantry', { name: 'Butter', quantity, unit: 'g', ...extra })).body.data;
}

test('#1891: taking 30 from 250 leaves 220, and the answer says what was taken', async () => {
  const item = await butter();
  const r = await call('POST', `/pantry/${item.id}/take`, { amount: 30 });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.quantity, 220);
  assert.equal(r.body.taken, 30);
  assert.equal(r.body.data.id, item.id);
  assert.equal(r.body.data.product_id, item.product_id, 'the batch stays in its product');
  assert.equal(itemRow(item.id).quantity, 220);
});

test('#1891: the request carries the amount, so two takes sent from the same seen quantity both count', async () => {
  const item = await butter();
  // One after the other, each sent knowing 250: 190, not 220.
  await call('POST', `/pantry/${item.id}/take`, { amount: 30 });
  const second = await call('POST', `/pantry/${item.id}/take`, { amount: 30 });
  assert.equal(second.body.data.quantity, 190);
  // Sent together, both from what the page showed: both count again (the
  // handler runs synchronously, so this proves the relative request, not a race).
  const both = await Promise.all([
    call('POST', `/pantry/${item.id}/take`, { amount: 40 }),
    call('POST', `/pantry/${item.id}/take`, { amount: 50 }),
  ]);
  assert.deepEqual(both.map((r) => r.status), [200, 200]);
  assert.equal(itemRow(item.id).quantity, 100);
  // The PATCH of the stepper still sets the quantity as a whole.
  const patched = await call('PATCH', `/pantry/${item.id}`, { quantity: 300 });
  assert.equal(patched.body.data.quantity, 300);
});

test('#1891: more than is there sets the batch to 0 and says how much was really taken', async () => {
  const item = await butter(20);
  const r = await call('POST', `/pantry/${item.id}/take`, { amount: 30 });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.quantity, 0);
  assert.equal(r.body.taken, 20);
  // From an empty batch nothing is taken, and the batch stays (it is not deleted).
  const empty = await call('POST', `/pantry/${item.id}/take`, { amount: 5 });
  assert.equal(empty.status, 200);
  assert.equal(empty.body.data.quantity, 0);
  assert.equal(empty.body.taken, 0);
  assert.ok(itemRow(item.id), 'the empty batch is still there');
});

test('#1891: the amount is in the unit of the batch and rounded like every quantity', async () => {
  const flour = (await call('POST', '/pantry', { name: 'Mehl', quantity: 1.5, unit: 'kg' })).body.data;
  const r = await call('POST', `/pantry/${flour.id}/take`, { amount: 0.25 });
  assert.equal(r.body.data.quantity, 1.25, '0.25 kg, not 0.25 g: no conversion');
  assert.equal(r.body.data.unit, 'kg');
  const odd = await call('POST', `/pantry/${flour.id}/take`, { amount: 0.333 });
  assert.equal(odd.body.taken, 0.33);
  assert.equal(odd.body.data.quantity, 0.92);
});

test('#1891: the undo puts back what was taken, on top of a change made in between', async () => {
  const item = await butter();
  const took = await call('POST', `/pantry/${item.id}/take`, { amount: 30 });
  assert.equal(took.body.data.quantity, 220);
  // Someone steps the batch down in the window of the toast.
  await call('PATCH', `/pantry/${item.id}`, { quantity: 120 });
  const undo = await call('POST', `/pantry/${item.id}/take/undo`, { amount: took.body.taken });
  assert.equal(undo.status, 200);
  assert.equal(undo.body.data.quantity, 150, 'added, not written back as 250');
  assert.equal(undo.body.taken, undefined, 'the undo answers with the item only');
  // An undo of a take that hit 0 puts back only what was there.
  const small = await butter(20);
  const all = await call('POST', `/pantry/${small.id}/take`, { amount: 100 });
  const back = await call('POST', `/pantry/${small.id}/take/undo`, { amount: all.body.taken });
  assert.equal(back.body.data.quantity, 20);
});

test('#1891: the undo stops at the cap of every quantity, and says what the batch holds then', async () => {
  const { MAX_PANTRY_QUANTITY } = await import('../public/shared/pantry-units.ts');
  const item = await butter(MAX_PANTRY_QUANTITY - 10);
  const back = await call('POST', `/pantry/${item.id}/take/undo`, { amount: 100 });
  assert.equal(back.status, 200);
  assert.equal(back.body.data.quantity, MAX_PANTRY_QUANTITY, 'not 1,000,090');
  assert.equal(itemRow(item.id).quantity, MAX_PANTRY_QUANTITY);
  const took = await call('POST', `/pantry/${item.id}/take`, { amount: MAX_PANTRY_QUANTITY });
  assert.deepEqual([took.body.data.quantity, took.body.taken], [0, MAX_PANTRY_QUANTITY]);
});

test('#1891: a take changes the total of the product in GET /pantry', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  db.prepare('DELETE FROM pantry_products').run();
  const fridge = await butter(250);
  await butter(250, { expires_on: '2099-01-01' });
  await call('POST', `/pantry/${fridge.id}/take`, { amount: 30 });
  const list = await call('GET', '/pantry');
  const product = list.body.products.find((/** @type {any} */ p) => p.id === fridge.product_id);
  assert.equal(product.batch_count, 2);
  assert.equal(product.total_quantity, 470);
});

test('#1891: 0, a negative amount and one that is not a number are refused, nothing changes', async () => {
  const item = await butter();
  for (const [body, field] of [
    [{ amount: 0 }, { path: 'body/amount', rule: 'minimum' }],
    [{ amount: -30 }, { path: 'body/amount', rule: 'minimum' }],
    [{ amount: 0.001 }, { path: 'body/amount', rule: 'minimum' }],
    [{ amount: 1_000_001 }, { path: 'body/amount', rule: 'maximum' }],
    [{ amount: '30' }, { path: 'body/amount', rule: 'type' }],
    [{ amount: null }, { path: 'body/amount', rule: 'type' }],
    [{ amount: true }, { path: 'body/amount', rule: 'type' }],
    [{}, { path: 'body/amount', rule: 'required' }],
    [{ quantity: 30 }, { path: 'body/amount', rule: 'required' }],
    [undefined, { path: 'body', rule: 'required' }],
  ]) {
    for (const route of [`/pantry/${item.id}/take`, `/pantry/${item.id}/take/undo`]) {
      const r = await call('POST', route, body);
      assert.equal(r.status, 400, `${route} ${JSON.stringify(body)}`);
      assert.equal(r.body.reason, 'validation');
      assert.equal(r.body.error, 'The request does not match the documented schema.', 'an English refusal');
      assert.deepEqual(r.body.fields, [field], `${route} ${JSON.stringify(body)}`);
    }
  }
  assert.equal(itemRow(item.id).quantity, 250, 'no refused request changed the batch');
});

test('#1891: an unknown batch is a 404, an id that is not plain digits a 400', async () => {
  for (const route of ['/pantry/999999/take', '/pantry/999999/take/undo']) {
    const r = await call('POST', route, { amount: 1 });
    assert.deepEqual([r.status, r.body.error], [404, 'Item not found.'], route);
  }
  for (const id of ['abc', '1e2', '0x10']) {
    const r = await call('POST', `/pantry/${id}/take`, { amount: 1 });
    assert.equal(r.status, 400, id);
    assert.deepEqual(r.body.fields, [{ path: 'path/itemId', rule: 'type' }], id);
  }
});

test('#1891: take and undo are pantry writes, so pantry read gets 403 on both axes', () => {
  for (const path of ['/pantry/5/take', '/pantry/5/take/undo']) {
    const session = sessionModuleAccessRequirement(path, 'POST');
    assert.deepEqual(session, { moduleKey: 'pantry', access: 'write' }, path);
    assert.equal(moduleAccessVerdict({ pantry: 'read' }, session.moduleKey, session.access), MODULE_ACCESS_READ_ONLY, path);
    const token = tokenAccessRequirement(path, 'POST');
    assert.equal(tokenAllows(['pantry:read'], token.moduleKey, token.access), false, path);
    assert.equal(tokenAllows(['pantry:write'], token.moduleKey, token.access), true, path);
  }
});

// --------------------------------------------------------------------------
// Optimistic concurrency for PATCH /pantry/:id (#3388)
// --------------------------------------------------------------------------

test('#3388: every batch write increments version, and GET /pantry carries it', async () => {
  const { takeIngredientsFromPantry } = await import('../server/services/pantry-take.js');
  const created = await call('POST', '/pantry', { name: 'Haferflocken', quantity: 500, unit: 'g', location_id: 1 });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.version, 1, 'a new batch starts at version 1');
  const id = created.body.data.id;

  // Empty PATCH changes nothing and keeps version.
  const noop = await call('PATCH', `/pantry/${id}`, {});
  assert.equal(noop.status, 200);
  assert.equal(noop.body.data.version, 1);

  // PATCH with matching expected_version writes and increments version.
  const patched = await call('PATCH', `/pantry/${id}`, { quantity: 400, expected_version: 1 });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.data.version, 2);

  // Take increments version (even when hitting 0, or already at 0).
  const took = await call('POST', `/pantry/${id}/take`, { amount: 30 });
  assert.equal(took.status, 200);
  assert.equal(took.body.data.version, 3);

  // Take undo increments version.
  const undone = await call('POST', `/pantry/${id}/take/undo`, { amount: 30 });
  assert.equal(undone.status, 200);
  assert.equal(undone.body.data.version, 4);

  // PUT increments version.
  const put = await call('PUT', `/pantry/${id}`, { name: 'Haferflocken', quantity: 450, unit: 'g', location_id: 1, category: 'Sonstiges' });
  assert.equal(put.status, 200);
  assert.equal(put.body.data.version, 5);

  // Recipe take-from-pantry and its undo increment version.
  const recipeTake = takeIngredientsFromPantry(db, [
    { name: 'Haferflocken', quantity: '50 g', pantry_product_id: created.body.data.product_id },
  ]);
  assert.equal(itemRow(id).version, 6);
  const recipeUndo = await call('POST', '/pantry/take/undo', { changes: recipeTake.changes });
  assert.equal(recipeUndo.status, 200);
  assert.equal(itemRow(id).version, 7);

  // Shopping import merge and undo increment version.
  const list = await call('POST', '/shopping', { name: 'Vorrat-Version' });
  const listId = list.body.data.id;
  const sItem = await call('POST', `/shopping/${listId}/items`, { name: 'Haferflocken', quantity: '100 g', category: 'Sonstiges' });
  await call('PATCH', `/shopping/items/${sItem.body.data.id}`, { is_checked: 1 });
  const imported = await call('POST', '/pantry/import-shopping', {
    list_id: listId,
    items: [{ shopping_item_id: sItem.body.data.id, quantity: 100, unit: 'g', location_id: 1 }],
  });
  assert.equal(imported.status, 200);
  assert.equal(imported.body.data.merged, 1);
  assert.equal(itemRow(id).version, 8);
  const importUndo = await call('POST', '/pantry/import-shopping/undo', { changes: imported.body.data.changes });
  assert.equal(importUndo.status, 200);
  assert.equal(itemRow(id).version, 9);

  // GET /pantry includes version and matches PantryListResponse.
  const listRes = await call('GET', '/pantry');
  assert.equal(listRes.status, 200);
  const errors = validate({ $ref: '#/components/schemas/PantryListResponse' }, listRes.body);
  assert.equal(errors.length, 0, `GET /pantry matches PantryListResponse: ${errors.join('; ')}`);
  assert.equal(listRes.body.data.find((/** @type {any} */ i) => i.id === id)?.version, 9);
});

test('#3388: PATCH /pantry/:id refuses stale expected_version with 409 and current batch, also after ABA', async () => {
  const item = await butter(250);
  assert.equal(item.version, 1);

  // ABA: another device takes 30 and puts 30 back (stock is 250 again, version is 3).
  await call('POST', `/pantry/${item.id}/take`, { amount: 30 });
  await call('POST', `/pantry/${item.id}/take/undo`, { amount: 30 });
  assert.equal(itemRow(item.id).quantity, 250);
  assert.equal(itemRow(item.id).version, 3);

  // A late or parked PATCH carrying version 1 is refused with 409 and the current batch.
  const conflict = await call('PATCH', `/pantry/${item.id}`, { quantity: 150, expected_version: 1 });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, 409);
  assert.equal(conflict.body.reason, 'pantry_item_changed');
  assert.equal(conflict.body.data.id, item.id);
  assert.equal(conflict.body.data.quantity, 250);
  assert.equal(conflict.body.data.version, 3);
  assert.equal(itemRow(item.id).quantity, 250, 'the refused write left the row untouched');
  assert.equal(itemRow(item.id).version, 3);

  // Stale expected_version with no other fields still answers 409.
  const noopConflict = await call('PATCH', `/pantry/${item.id}`, { expected_version: 1 });
  assert.equal(noopConflict.status, 409);
  assert.equal(noopConflict.body.reason, 'pantry_item_changed');

  // Matching expected_version succeeds.
  const ok = await call('PATCH', `/pantry/${item.id}`, { quantity: 150, expected_version: 3 });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.quantity, 150);
  assert.equal(ok.body.data.version, 4);

  // Omitting expected_version stays backwards-compatible (e.g. iOS client).
  const legacy = await call('PATCH', `/pantry/${item.id}`, { quantity: 100 });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.body.data.quantity, 100);
  assert.equal(legacy.body.data.version, 5);
});

test('#3388: invalid expected_version is refused by the OpenAPI schema with 400 before 404/409', async () => {
  const item = await butter(250);
  for (const bad of [0, -1, 1.5, '1', null, true]) {
    for (const id of [item.id, 999999]) {
      const r = await call('PATCH', `/pantry/${id}`, { quantity: 150, expected_version: bad });
      assert.equal(r.status, 400, `id=${id} expected_version=${JSON.stringify(bad)}`);
      assert.equal(r.body.reason, 'validation');
      assert.equal(r.body.fields[0].path, 'body/expected_version');
    }
  }
  assert.equal(itemRow(item.id).quantity, 250);
  assert.equal(itemRow(item.id).version, 1);
});

test('#3388: migration 297 adds version DEFAULT 1 to existing batches and is idempotent', async () => {
  const { openSchemaDb, migrateTo } = await import('./helpers/schema-db.js');
  const legacy = openSchemaDb({ upTo: 296 });
  try {
    legacy.prepare("INSERT INTO pantry_items (name, quantity, unit, category) VALUES ('Alt', 2, 'pcs', 'Sonstiges')").run();
    assert.equal(legacy.prepare('PRAGMA table_info(pantry_items)').all().some((/** @type {any} */ c) => c.name === 'version'), false);
    migrateTo(legacy, 297);
    const row = /** @type {any} */ (legacy.prepare("SELECT version FROM pantry_items WHERE name = 'Alt'").get());
    assert.equal(row.version, 1);
    const m297 = dbmod.MIGRATIONS.find((/** @type {any} */ m) => m.version === 297);
    assert.ok(m297 && typeof m297.up === 'function', 'migration 297 is registered with an up() function');
    assert.doesNotThrow(() => {
      if (typeof m297.up === 'function') m297.up(/** @type {any} */ (legacy));
    }, 'running migration 297 again is a no-op');
  } finally {
    legacy.close();
  }
});

// --------------------------------------------------------------------------
// Editing a product as a whole: rename, unit, merge, delete with batches
// (#1448, step 5)
// --------------------------------------------------------------------------
const productOf = (/** @type {number} */ id) => db.prepare('SELECT * FROM pantry_products WHERE id = ?').get(id);
const batchesIn = (/** @type {number} */ productId) => /** @type {any[]} */ (db.prepare('SELECT * FROM pantry_items WHERE product_id = ? ORDER BY id').all(productId));
const remindersOf = (/** @type {number} */ itemId) => db.prepare("SELECT COUNT(*) AS n FROM reminders WHERE entity_type = 'pantry_item' AND entity_id = ?").get(itemId).n;
const addReminder = (/** @type {number} */ itemId) => db.prepare(
  "INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('pantry_item', ?, '2030-01-01T08:00:00Z', ?)",
).run(itemId, USER);
const matchOf = (/** @type {string} */ key) => db.prepare('SELECT product_id FROM pantry_product_matches WHERE ingredient_key = ?').get(key)?.product_id ?? null;
const addMatch = (/** @type {string} */ key, /** @type {number} */ productId) => db.prepare(
  'INSERT INTO pantry_product_matches (ingredient_key, product_id, confirmed_by) VALUES (?, ?, ?)',
).run(key, productId, USER);

/**
 * The answer matches the schema its operation documents for its status.
 * @param {string} method @param {string} path @param {{ status: number, body: any }} r
 */
function answersAsDocumented(method, path, r) {
  const schema = spec.paths[path][method].responses[r.status]?.content?.['application/json']?.schema;
  assert.ok(schema, `${method} ${path} documents a body for ${r.status}`);
  assert.deepEqual(validate(schema, r.body), [], `${method} ${path} ${r.status} as documented`);
}

/** A best-before day `days` from the household's today, so a batch gets its expiry reminder whenever the suite runs. */
const { todayKey: householdDay, shiftDateKey } = await import('../server/utils/timezone.js');
const inDays = (/** @type {number} */ days) => shiftDateKey(householdDay(db), days);

function freshStock() {
  db.prepare('DELETE FROM pantry_items').run();
  db.prepare('DELETE FROM pantry_products').run();
  db.prepare("DELETE FROM reminders WHERE entity_type = 'pantry_item'").run();
}

test('step 5: PATCH /pantry/products/:id renames a product with all its batches, versions go up, the answer is the product', async () => {
  freshStock();
  const a = await call('POST', '/pantry', { name: 'Milch', quantity: 2, unit: 'l', category: 'Milchprodukte' });
  const b = await call('POST', '/pantry', { name: 'milch ', quantity: 1, unit: 'l', category: 'Milchprodukte' });
  const productId = a.body.data.product_id;
  assert.equal(b.body.data.product_id, productId);
  addMatch('milch', productId);
  const before = batchesIn(productId).map((row) => row.version);

  const r = await call('PATCH', `/pantry/products/${productId}`, { name: '  Vollmilch ', category: 'Getränke', min_quantity: 3 });
  assert.equal(r.status, 200);
  answersAsDocumented('patch', '/api/v1/pantry/products/{productId}', r);
  assert.deepEqual(
    (({ id, name, unit, category, min_quantity, batch_count, total_quantity, match_count }) => ({ id, name, unit, category, min_quantity, batch_count, total_quantity, match_count }))(r.body.data),
    { id: productId, name: 'Vollmilch', unit: 'l', category: 'Getränke', min_quantity: 3, batch_count: 2, total_quantity: 3, match_count: 1 },
    'the same product, renamed (trimmed), with its batches, total and recipe match',
  );
  assert.equal(productOf(productId).name_key, 'vollmilch');
  const after = batchesIn(productId);
  assert.deepEqual(after.map((row) => [row.name, row.unit, row.category, row.quantity]),
    [['Vollmilch', 'l', 'Getränke', 2], ['Vollmilch', 'l', 'Getränke', 1]], 'every batch mirrors the new name and category, quantities stay');
  assert.deepEqual(after.map((row) => row.version), before.map((/** @type {number} */ v) => v + 1), 'each batch written gets version + 1 (#3388)');
  assert.equal(matchOf('milch'), productId, 'the recipe match stays on the product');

  // A stale stepper write of a batch is refused now, like after any other batch write.
  const stale = await call('PATCH', `/pantry/${a.body.data.id}`, { quantity: 5, expected_version: before[0] });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.reason, 'pantry_item_changed');

  // A start of the server finds nothing to re-home: names and keys agree.
  const { groupBatchesIntoProducts, productKey } = await import('../server/services/pantry-products.js');
  assert.deepEqual(groupBatchesIntoProducts(db, (name) => productKey(name) ?? ''), { batches: 0, created: 0 });
});

test('step 5: a unit change relabels every batch without converting, only changed batches count as written', async () => {
  freshStock();
  const a = await call('POST', '/pantry', { name: 'Reis', quantity: 500, unit: 'pcs' });
  const b = await call('POST', '/pantry', { name: 'reis', quantity: 250, unit: 'pcs' });
  const productId = a.body.data.product_id;

  const r = await call('PATCH', `/pantry/products/${productId}`, { unit: 'g' });
  assert.equal(r.status, 200);
  assert.deepEqual(batchesIn(productId).map((row) => [row.name, row.unit, row.quantity]),
    [['Reis', 'g', 500], ['reis', 'g', 250]], 'the unit changes, the amounts and the spelling of each batch stay');

  // Nothing new: nothing is written, no version moves, not even on a batch
  // filed in a category of its own.
  db.prepare("UPDATE pantry_items SET category = 'Haushalt' WHERE id = ?").run(b.body.data.id);
  const versions = batchesIn(productId).map((row) => row.version);
  const categories = batchesIn(productId).map((row) => row.category);
  assert.notEqual(categories[0], categories[1], 'the two batches are in different categories');
  const same = await call('PATCH', `/pantry/products/${productId}`, { unit: 'g', name: 'Reis', category: productOf(productId).category });
  assert.equal(same.status, 200);
  assert.deepEqual(batchesIn(productId).map((row) => row.version), versions);
  assert.deepEqual(batchesIn(productId).map((row) => row.category), categories);
  const empty = await call('PATCH', `/pantry/products/${productId}`, {});
  assert.equal(empty.status, 200);
  assert.equal(empty.body.data.unit, 'g');
  assert.equal(b.body.data.product_id, productId);

  // The minimum: sent as null it clears, left out it stays.
  await call('PATCH', `/pantry/products/${productId}`, { min_quantity: 100 });
  assert.equal(productOf(productId).min_quantity, 100);
  await call('PATCH', `/pantry/products/${productId}`, { name: 'Basmati' });
  assert.equal(productOf(productId).min_quantity, 100);
  await call('PATCH', `/pantry/products/${productId}`, { min_quantity: null });
  assert.equal(productOf(productId).min_quantity, null);
});

test('step 5: a PATCH writes to the batches only the fields it changes; a batch in a category of its own keeps it until the category changes', async () => {
  freshStock();
  const a = await call('POST', '/pantry', { name: 'Milch', quantity: 2, unit: 'l', category: 'Milchprodukte' });
  const b = await call('POST', '/pantry', { name: 'Milch', quantity: 1, unit: 'l', category: 'Milchprodukte', location_id: null });
  const productId = a.body.data.product_id;
  assert.equal(b.body.data.product_id, productId);
  // The batch dialog files the first batch under "Getränke"; the product follows it, the second batch does not.
  const moved = await call('PUT', `/pantry/${a.body.data.id}`, { name: 'Milch', quantity: 2, unit: 'l', category: 'Getränke' });
  assert.equal(moved.status, 200);
  assert.equal(productOf(productId).category, 'Getränke');
  const state = () => batchesIn(productId).map((row) => [row.id, row.name, row.category, row.version]);
  const start = state();
  assert.deepEqual(start.map(([, , category]) => category), ['Getränke', 'Milchprodukte']);

  // The minimum alone touches no batch.
  assert.equal((await call('PATCH', `/pantry/products/${productId}`, { min_quantity: 5 })).status, 200);
  assert.equal(productOf(productId).min_quantity, 5);
  assert.deepEqual(state(), start, 'no category moves, no version moves');

  // A rename writes the name, and only the name.
  assert.equal((await call('PATCH', `/pantry/products/${productId}`, { name: 'Vollmilch' })).status, 200);
  const renamed = state();
  assert.deepEqual(renamed.map(([, name, category]) => [name, category]), [['Vollmilch', 'Getränke'], ['Vollmilch', 'Milchprodukte']]);
  assert.deepEqual(renamed.map(([, , , version]) => version), start.map(([, , , version]) => /** @type {number} */ (version) + 1));

  // The category, sent and different from the product's, puts every batch in it.
  assert.equal((await call('PATCH', `/pantry/products/${productId}`, { category: 'Sonstiges' })).status, 200);
  const unified = state();
  assert.deepEqual(unified.map(([, , category]) => category), ['Sonstiges', 'Sonstiges']);
  assert.deepEqual(unified.map(([, , , version]) => version), renamed.map(([, , , version]) => /** @type {number} */ (version) + 1));
});

test('step 5: renaming into the name and unit of another product is refused with 409, nothing changes', async () => {
  freshStock();
  const milk = await call('POST', '/pantry', { name: 'Milch', quantity: 2, unit: 'l' });
  const whole = await call('POST', '/pantry', { name: 'Vollmilch', quantity: 1, unit: 'l' });
  const other = await call('POST', '/pantry', { name: 'Vollmilch', quantity: 1, unit: 'pcs' });
  const milkId = milk.body.data.product_id;

  const r = await call('PATCH', `/pantry/products/${milkId}`, { name: 'VOLLMILCH' });
  assert.equal(r.status, 409);
  answersAsDocumented('patch', '/api/v1/pantry/products/{productId}', r);
  assert.equal(r.body.reason, 'pantry_product_exists');
  assert.equal(r.body.data.id, whole.body.data.product_id, 'the answer names the product a merge would go into');
  assert.equal(productOf(milkId).name, 'Milch', 'the product keeps its name');
  assert.equal(itemRow(milk.body.data.id).name, 'Milch', 'and so does its batch');

  // The same name in another unit is another product: allowed.
  const pcs = await call('PATCH', `/pantry/products/${milkId}`, { name: 'Vollmilch', unit: 'bottle' });
  assert.equal(pcs.status, 200);
  // A unit change into a pair that exists is the same refusal.
  const unit = await call('PATCH', `/pantry/products/${milkId}`, { unit: 'pcs' });
  assert.equal(unit.status, 409);
  assert.equal(unit.body.data.id, other.body.data.product_id);
  // A change of case only is the product itself, no conflict.
  const own = await call('PATCH', `/pantry/products/${milkId}`, { name: 'vollMilch' });
  assert.equal(own.status, 200);
  assert.equal(itemRow(milk.body.data.id).name, 'vollMilch');
});

test('step 5: PATCH /pantry/products/:id refuses what the schema and the route cannot take', async () => {
  freshStock();
  const made = await call('POST', '/pantry', { name: 'Senf', quantity: 1 });
  const productId = made.body.data.product_id;
  for (const bad of [{ name: '   ' }, { unit: 'barrel' }, { category: 'Nope' }, { min_quantity: -1 }, { name: 5 }]) {
    const r = await call('PATCH', `/pantry/products/${productId}`, bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  assert.equal(productOf(productId).name, 'Senf');
  assert.equal((await call('PATCH', '/pantry/products/999999', { name: 'X' })).status, 404);
  assert.equal((await call('PATCH', '/pantry/products/0', { name: 'X' })).status, 400);
});

test('step 5: merge moves batches, recipe matches and the minimum rule, then the source goes', async () => {
  freshStock();
  const milk = await call('POST', '/pantry', { name: 'Milch', quantity: 2, unit: 'l', category: 'Milchprodukte', min_quantity: 4 });
  const milk2 = await call('POST', '/pantry', { name: 'milch', quantity: 1, unit: 'l', category: 'Milchprodukte', expires_on: inDays(10) });
  const whole = await call('POST', '/pantry', { name: 'Vollmilch', quantity: 1, unit: 'l', category: 'Getränke' });
  const source = milk.body.data.product_id;
  const target = whole.body.data.product_id;
  addMatch('milch', source);
  addMatch('frische milch', source);
  addMatch('vollmilch', target);
  // The dated batch has its expiry reminder from the create.
  assert.equal(remindersOf(milk2.body.data.id), 1);
  const versions = batchesIn(source).map((row) => row.version);

  const r = await call('POST', `/pantry/products/${source}/merge`, { into: target });
  assert.equal(r.status, 200);
  answersAsDocumented('post', '/api/v1/pantry/products/{productId}/merge', r);
  assert.equal(r.body.batches, 2);
  assert.equal(r.body.matches, 2);
  assert.equal(r.body.data.id, target);
  assert.equal(r.body.data.batch_count, 3);
  assert.equal(r.body.data.total_quantity, 4);
  assert.equal(r.body.data.match_count, 3);
  assert.equal(productOf(source), undefined, 'the source is gone');
  const moved = /** @type {any[]} */ ([itemRow(milk.body.data.id), itemRow(milk2.body.data.id)]);
  assert.deepEqual(moved.map((/** @type {any} */ row) => [row.product_id, row.name, row.category, row.quantity, row.expires_on]), [
    [target, 'Vollmilch', 'Getränke', 2, null],
    [target, 'Vollmilch', 'Getränke', 1, inDays(10)],
  ], 'the batches take the name and category of the target and keep amount and date');
  assert.deepEqual(moved.map((/** @type {any} */ row) => row.version), versions.map((/** @type {number} */ v) => v + 1));
  assert.equal(matchOf('milch'), target);
  assert.equal(matchOf('frische milch'), target);
  assert.equal(remindersOf(milk2.body.data.id), 1, 'a moved batch keeps its reminder');
  // The target had no minimum: it takes the source's.
  assert.equal(productOf(target).min_quantity, 4);

  // A target with a minimum of its own keeps it.
  const beer = await call('POST', '/pantry', { name: 'Bier', quantity: 6, unit: 'bottle', min_quantity: 2 });
  const pils = await call('POST', '/pantry', { name: 'Pils', quantity: 6, unit: 'bottle', min_quantity: 12 });
  const merged = await call('POST', `/pantry/products/${beer.body.data.product_id}/merge`, { into: pils.body.data.product_id });
  assert.equal(merged.status, 200);
  assert.equal(productOf(pils.body.data.product_id).min_quantity, 12);

  // Nothing for the start-up grouping to undo.
  const { groupBatchesIntoProducts, productKey } = await import('../server/services/pantry-products.js');
  assert.deepEqual(groupBatchesIntoProducts(db, (name) => productKey(name) ?? ''), { batches: 0, created: 0 });
});

test('step 5: merge refuses a unit mismatch, a product into itself and unknown products, nothing changes', async () => {
  freshStock();
  const g = await call('POST', '/pantry', { name: 'Mehl', quantity: 500, unit: 'g' });
  const kg = await call('POST', '/pantry', { name: 'Weizenmehl', quantity: 1, unit: 'kg' });
  const source = g.body.data.product_id;

  const mismatch = await call('POST', `/pantry/products/${source}/merge`, { into: kg.body.data.product_id });
  assert.equal(mismatch.status, 409);
  answersAsDocumented('post', '/api/v1/pantry/products/{productId}/merge', mismatch);
  assert.equal(mismatch.body.reason, 'pantry_product_unit_mismatch');
  assert.equal(itemRow(g.body.data.id).product_id, source, 'the batch stays where it was');
  assert.ok(productOf(source));

  const same = await call('POST', `/pantry/products/${source}/merge`, { into: source });
  assert.equal(same.status, 400);
  assert.equal(same.body.reason, 'pantry_product_merge_same');
  assert.equal((await call('POST', `/pantry/products/${source}/merge`, { into: 999999 })).status, 404);
  assert.equal((await call('POST', `/pantry/products/999999/merge`, { into: source })).status, 404);
  assert.equal((await call('POST', `/pantry/products/${source}/merge`, {})).status, 400);
  assert.equal((await call('POST', `/pantry/products/${source}/merge`, { into: 'x' })).status, 400);
  assert.ok(productOf(source));
});

test('step 5: DELETE /pantry/products/:id?batches=N deletes the batches with their reminders, the product and its matches', async () => {
  freshStock();
  const a = await call('POST', '/pantry', { name: 'Joghurt', quantity: 2, expires_on: inDays(20) });
  const b = await call('POST', '/pantry', { name: 'joghurt', quantity: 1, expires_on: inDays(30) });
  const keep = await call('POST', '/pantry', { name: 'Quark', quantity: 1, expires_on: inDays(20) });
  const productId = a.body.data.product_id;
  // Each dated batch has its expiry reminder from the create.
  for (const id of [a.body.data.id, b.body.data.id, keep.body.data.id]) assert.equal(remindersOf(id), 1);
  addMatch('joghurt', productId);

  // Without `batches` it stays the refusal of before.
  const refused = await call('DELETE', `/pantry/products/${productId}`);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.reason, 'pantry_product_has_batches');

  // A number that no longer holds (a batch was booked in meanwhile): nothing goes.
  const changed = await call('DELETE', `/pantry/products/${productId}?batches=1`);
  assert.equal(changed.status, 409);
  assert.equal(changed.body.reason, 'pantry_product_batches_changed');
  assert.equal(changed.body.count, 2);
  assert.equal(batchesIn(productId).length, 2);
  assert.equal(remindersOf(a.body.data.id), 1);

  const r = await call('DELETE', `/pantry/products/${productId}?batches=2`);
  assert.equal(r.status, 204);
  assert.equal(productOf(productId), undefined);
  assert.equal(itemRow(a.body.data.id), undefined);
  assert.equal(itemRow(b.body.data.id), undefined);
  assert.equal(remindersOf(a.body.data.id), 0, 'the reminder of each batch goes with it');
  assert.equal(remindersOf(b.body.data.id), 0);
  assert.equal(matchOf('joghurt'), null, 'the recipe match goes with the product');
  assert.equal(remindersOf(keep.body.data.id), 1, 'another product keeps its reminder');
  assert.ok(itemRow(keep.body.data.id));

  // batches=0 is the delete of an empty product; a malformed number is a 400.
  const lone = await call('POST', '/pantry', { name: 'Kakao', quantity: 1 });
  await call('DELETE', `/pantry/${lone.body.data.id}`);
  assert.equal((await call('DELETE', `/pantry/products/${lone.body.data.product_id}?batches=-1`)).status, 400);
  assert.equal((await call('DELETE', `/pantry/products/${lone.body.data.product_id}?batches=x`)).status, 400);
  assert.equal((await call('DELETE', `/pantry/products/${lone.body.data.product_id}?batches=0`)).status, 204);
});

test('step 5: DELETE /pantry/:id still clears the reminder of the batch (deletePantryBatch)', async () => {
  freshStock();
  const a = await call('POST', '/pantry', { name: 'Sahne', quantity: 1 });
  addReminder(a.body.data.id);
  assert.equal((await call('DELETE', `/pantry/${a.body.data.id}`)).status, 204);
  assert.equal(remindersOf(a.body.data.id), 0);
});

test('step 5: edit, merge and delete of a product are pantry writes on both axes', async () => {
  const { sessionModuleAccessRequirement, tokenAccessRequirement } = await import('../server/scopes.js');
  for (const ask of [sessionModuleAccessRequirement, tokenAccessRequirement]) {
    assert.deepEqual(ask('/pantry/products/5', 'PATCH'), { moduleKey: 'pantry', access: 'write' });
    assert.deepEqual(ask('/pantry/products/5/merge', 'POST'), { moduleKey: 'pantry', access: 'write' });
    assert.deepEqual(ask('/pantry/products/5', 'DELETE'), { moduleKey: 'pantry', access: 'write' });
  }
});
