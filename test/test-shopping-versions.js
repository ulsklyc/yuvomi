/**
 * Test: Laufnummern der Einkaufslisten (Migration v196, GET /shopping/versions)
 * Zweck: Die Zusage "ein offener Zettel sieht, was ein anderer aendert" haengt
 *        an drei Stuecken, und die laufen hier durch den ECHTEN Server
 *        (server/index.js ueber test/server-ready.js): Session-Auth, das
 *        Modul-Gate fuer Mitglieder, die Token-Scopes, CSRF - nichts davon
 *        sieht ein Router auf einer nackten Express-App.
 *        1. Zugang: 401 ohne Sitzung, 403 fuer ein Mitglied ohne Einkaufs-
 *           Zugriff, 403 fuer ein Token ohne shopping:read.
 *        2. Der Zaehler: jede Liste hat von Anfang an eine Zeile (die erste
 *           Aenderung darf nicht als Ausgangsstand verloren gehen), jeder
 *           Schreibweg bewegt sie - auch einer an der Route vorbei -, ein
 *           Artikel, der die Liste wechselt, bewegt BEIDE Listen, ein Tag
 *           bewegt die Liste seines Artikels (ohne die Kaskade doppelt zu
 *           zaehlen), Umbenennen bewegt, Loeschen nimmt die Zeile mit.
 *        3. Die Quittung: die Artikel-Routen antworten mit
 *           `list_change: { list_id, before, after }`.
 *        Dazu der Backfill der Migration gegen eine Vor-v196-Datenbank.
 * Ausfuehren: node --test test/test-shopping-versions.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';

import { startTestServer, cookieHeader } from './server-ready.js';
import { tempDir } from './tmp-dir.js';

const { baseUrl: BASE } = await startTestServer({
  name: 'shopping-versions',
  env: { SESSION_SECRET: 'test-shopping-versions-secret-minimum-32' },
});
const { default: dbmod } = await import('../server/db.js').then((m) => ({ default: m }));
const { MIGRATIONS } = dbmod;
const db = dbmod.get();

await fetch(`${BASE}/api/v1/auth/setup`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', display_name: 'Admin', password: 'adminpass123' }),
});

async function login(username, password) {
  const res = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200, `login ${username}`);
  const cookie = cookieHeader(res.headers.get('set-cookie'));
  const me = await (await fetch(`${BASE}/api/v1/auth/me`, { headers: { Cookie: cookie } })).json();
  return { cookie, csrfToken: me.csrfToken };
}

const admin = await login('admin', 'adminpass123');

function as(session) {
  const headers = { 'Content-Type': 'application/json', Cookie: session.cookie, 'X-CSRF-Token': session.csrfToken };
  return async (method, path, body) => {
    const res = await fetch(`${BASE}/api/v1${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
}
const call = as(admin);

const versionOf = (listId) => db.prepare('SELECT version FROM shopping_list_changes WHERE list_id = ?').get(listId)?.version ?? null;
async function newList(name) {
  const r = await call('POST', '/shopping', { name });
  assert.equal(r.status, 201);
  return r.body.data.id;
}
async function addItem(listId, name = 'Milch') {
  const r = await call('POST', `/shopping/${listId}/items`, { name });
  assert.equal(r.status, 201);
  return r.body;
}

// Ein Mitglied ohne Einkaufs-Zugriff und ein Token ohne shopping:read.
const created = await call('POST', '/auth/users', { username: 'gast', display_name: 'Gast', password: 'gastpass123' });
assert.equal(created.status, 201);
const gastId = created.body.user.id;
const gate = await call('PUT', `/permissions/user/${gastId}`, { modules: { shopping: 'none' } });
assert.equal(gate.status, 200, 'Modul-Zugriff des Mitglieds auf none');
const gast = await login('gast', 'gastpass123');

const NOTES_TOKEN = 'yuvomi_test_notes_only_token';
db.prepare(`
  INSERT INTO api_tokens (name, token_hash, token_prefix, created_by, scopes)
  VALUES ('notes-only', ?, 'yuvomi_test', 1, ?)
`).run(crypto.createHash('sha256').update(NOTES_TOKEN).digest('hex'), JSON.stringify(['notes:read']));

// --------------------------------------------------------------------------
// 1. Zugang
// --------------------------------------------------------------------------
test('GET /shopping/versions: ohne Sitzung 401', async () => {
  const res = await fetch(`${BASE}/api/v1/shopping/versions`);
  assert.equal(res.status, 401);
});

test('GET /shopping/versions: ein Mitglied ohne Einkaufs-Zugriff bekommt 403', async () => {
  const r = await as(gast)('GET', '/shopping/versions');
  assert.equal(r.status, 403);
});

test('GET /shopping/versions: ein Token ohne shopping:read bekommt 403', async () => {
  const res = await fetch(`${BASE}/api/v1/shopping/versions`, { headers: { Authorization: `Bearer ${NOTES_TOKEN}` } });
  assert.equal(res.status, 403);
});

test('GET /shopping/versions: mit Sitzung die Laufnummern aller Listen', async () => {
  const list = await newList('Zugang');
  const r = await call('GET', '/shopping/versions');
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body.data));
  assert.deepEqual(r.body.data.find((row) => row.list_id === list), { list_id: list, version: 0 });
});

// --------------------------------------------------------------------------
// 2. Der Zaehler
// --------------------------------------------------------------------------
test('eine neue Liste hat sofort eine Zeile mit 0 - ihre erste Aenderung geht nicht als Ausgangsstand verloren', async () => {
  const list = await newList('Erste');
  assert.equal(versionOf(list), 0, 'die Zeile entsteht mit der Liste');
  await addItem(list);
  assert.ok(versionOf(list) >= 1, 'die ERSTE Aenderung bewegt die Nummer von 0 weg');
});

test('Einfuegen, Aendern und Loeschen eines Artikels bewegen die Laufnummer der Liste', async () => {
  const list = await newList('Trigger');
  const { data: item } = await addItem(list);
  const afterInsert = versionOf(list);
  assert.ok(afterInsert >= 1);

  await call('PATCH', `/shopping/items/${item.id}`, { is_checked: true });
  const afterUpdate = versionOf(list);
  assert.ok(afterUpdate > afterInsert, 'UPDATE (abhaken) bewegt die Nummer');

  await call('DELETE', `/shopping/items/${item.id}`);
  assert.ok(versionOf(list) > afterUpdate, 'DELETE bewegt die Nummer');
});

test('ein Schreibweg an der Route vorbei zaehlt genauso (der Grund fuer den Trigger)', async () => {
  const list = await newList('Direkt');
  const { data: item } = await addItem(list);
  const before = versionOf(list);
  // So schreiben Essensplan-Import, CalDAV-Sync und MCP: direkt in die Tabelle.
  db.prepare('UPDATE shopping_items SET is_checked = 1 WHERE id = ?').run(item.id);
  assert.ok(versionOf(list) > before);
});

test('Buchhaltung bewegt die Nummer nicht: outbound_dirty, updated_at, ein unveraenderter Sync-Schreibvorgang', async () => {
  const list = await newList('Buchhaltung');
  const { data: item } = await addItem(list);
  const before = versionOf(list);
  // So merkt markTodoOutbound() den Artikel fuer den CalDAV-Push vor, und so
  // raeumt der Push den Merker nach dem Versand - zwei UPDATEs, die kein
  // Zettel sieht und keine Quittung deckt.
  db.prepare('UPDATE shopping_items SET outbound_dirty = 1, outbound_attempts = 0 WHERE id = ?').run(item.id);
  db.prepare('UPDATE shopping_items SET outbound_dirty = 0, outbound_attempts = 0 WHERE id = ?').run(item.id);
  assert.equal(versionOf(list), before, 'der Push-Merker ist keine Aenderung, die ein Zettel sieht');
  // So schreibt upsertShoppingItem() (caldav-reminders-sync.js) jede
  // gespiegelte Zeile bei jedem Lauf - meist unveraendert.
  db.prepare('UPDATE shopping_items SET name = name, is_checked = is_checked, list_id = list_id WHERE id = ?').run(item.id);
  assert.equal(versionOf(list), before, 'ein Schreibvorgang ohne Aenderung bewegt nichts');
  db.prepare('UPDATE shopping_items SET name = ? WHERE id = ?').run('Hafermilch', item.id);
  assert.equal(versionOf(list), before + 1,
    'genau ein Schritt: das zweite UPDATE von trg_shopping_items_updated_at zaehlt nicht mit');
});

test('der eigene Haken auf einer gespiegelten Liste kostet kein Nachladen: nichts, was der Push schreibt, liegt hinter der Quittung', async () => {
  // Ein Konto, das es gibt (isMirrored prueft das), auf einer Adresse, die
  // sofort ablehnt: der Sofortversuch des Push laeuft nach der Antwort und
  // scheitert hier, wie er soll.
  const account = db.prepare(`
    INSERT INTO caldav_accounts (name, caldav_url, username, password)
    VALUES ('Radicale', 'http://127.0.0.1:9/', 'u', 'p')
  `).run().lastInsertRowid;
  const list = await newList('Spiegel');
  const { data: item } = await addItem(list, 'Milch');
  db.prepare(`
    UPDATE shopping_items
    SET external_uid = 'uid-spiegel', external_source = 'caldav', external_account_id = ?,
        external_object_url = 'http://127.0.0.1:9/spiegel.ics'
    WHERE id = ?
  `).run(account, item.id);

  const patched = await call('PATCH', `/shopping/items/${item.id}`, { is_checked: true });
  assert.equal(patched.status, 200);
  assert.equal(db.prepare('SELECT outbound_dirty FROM shopping_items WHERE id = ?').get(item.id).outbound_dirty, 1,
    'der Push ist vorgemerkt - die Route hat markTodoOutbound() wirklich durchlaufen');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(versionOf(list), patched.body.list_change.after,
    'Vormerken und Versuch des Push bewegen die Nummer nicht - die Quittung deckt den Haken ganz');
});

test('GET /shopping/:listId/items traegt die Laufnummer, zu der die Artikel gehoeren', async () => {
  const list = await newList('Stand');
  await addItem(list);
  const r = await call('GET', `/shopping/${list}/items`);
  assert.equal(r.status, 200);
  assert.equal(r.body.version, versionOf(list), 'derselbe Stand wie die Artikel - synchron gelesen');
});

test('ein Artikel, der die Liste wechselt, bewegt BEIDE Listen - auch die, die er verlaesst', async () => {
  const from = await newList('Von');
  const to = await newList('Nach');
  const { data: item } = await addItem(from);
  const fromBefore = versionOf(from);
  const toBefore = versionOf(to);
  // So schreibt caldav-reminders-sync.js, wenn die Zielliste einer Auswahl wechselt.
  db.prepare('UPDATE shopping_items SET list_id = ? WHERE id = ?').run(to, item.id);
  assert.ok(versionOf(from) > fromBefore, 'die verlassene Liste erfaehrt es');
  assert.ok(versionOf(to) > toBefore, 'die neue Liste erfaehrt es');
});

test('ein Tag, der kommt oder geht, bewegt die Liste seines Artikels', async () => {
  const list = await newList('Tags');
  const { data: item } = await addItem(list);
  const before = versionOf(list);
  // So schreibt setItemTags() (utils/task-tags.js) fuer den CalDAV-To-do-Sync:
  // erst DELETE, dann INSERT je Tag - beides ohne Umweg ueber eine Route.
  db.prepare('INSERT INTO shopping_item_tags (item_id, tag, tag_key) VALUES (?, ?, ?)').run(item.id, 'Bio', 'bio');
  const afterInsert = versionOf(list);
  assert.ok(afterInsert > before, 'ein neuer Tag bewegt die Nummer');
  db.prepare('DELETE FROM shopping_item_tags WHERE item_id = ?').run(item.id);
  assert.ok(versionOf(list) > afterInsert, 'ein entfernter Tag bewegt die Nummer');
});

test('die Tag-Kaskade eines geloeschten Artikels zaehlt nicht doppelt', async () => {
  const list = await newList('Kaskade');
  const { data: item } = await addItem(list);
  db.prepare('INSERT INTO shopping_item_tags (item_id, tag, tag_key) VALUES (?, ?, ?)').run(item.id, 'Bio', 'bio');
  const before = versionOf(list);
  // Die Kaskade raeumt den Tag, aber der Artikel ist da schon weg: das SELECT
  // im Tag-Trigger findet keine list_id mehr, gezaehlt wird nur der Artikel.
  const r = await call('DELETE', `/shopping/items/${item.id}`);
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT count(*) AS n FROM shopping_item_tags WHERE item_id = ?').get(item.id).n, 0, 'der Tag ist mit dem Artikel gegangen');
  assert.equal(versionOf(list), before + 1, 'genau ein Schritt fuer das Loeschen');
});

test('Umbenennen einer Liste bewegt ihre Nummer; Loeschen nimmt die Zeile mit', async () => {
  const list = await newList('Alt');
  const before = versionOf(list);
  await call('PUT', `/shopping/${list}`, { name: 'Neu' });
  assert.ok(versionOf(list) > before, 'die anderen Geraete sollen den neuen Namen sehen');

  await addItem(list);
  const r = await call('DELETE', `/shopping/${list}`);
  assert.equal(r.status, 200);
  assert.equal(versionOf(list), null, 'die Kaskade der Artikel darf die Zeile nicht wiederbeleben');
  const versions = await call('GET', '/shopping/versions');
  assert.ok(!versions.body.data.some((row) => row.list_id === list), 'die fehlende Zeile ist die Nachricht, dass die Liste weg ist');
});

test('Artikel zweier Listen zaehlen getrennt', async () => {
  const a = await newList('A');
  const b = await newList('B');
  await addItem(a);
  const va = versionOf(a);
  await addItem(b);
  assert.equal(versionOf(a), va);
});

// --------------------------------------------------------------------------
// 3. Die Quittung
// --------------------------------------------------------------------------
test('DELETE /shopping/:listId/items/checked mit { ids } loescht nur die genannten - der Zettel nennt, was er entfernt hat', async () => {
  const list = await newList('Genannt');
  const a = (await addItem(list, 'A')).data;
  const b = (await addItem(list, 'B')).data;
  for (const item of [a, b]) await call('PATCH', `/shopping/items/${item.id}`, { is_checked: true });
  // B hat jemand anderes im Undo-Fenster abgehakt; der Zettel hat nur A entfernt.
  const r = await call('DELETE', `/shopping/${list}/items/checked`, { ids: [a.id] });
  assert.equal(r.status, 200);
  assert.equal(r.body.deleted, 1);
  assert.deepEqual(db.prepare('SELECT name FROM shopping_items WHERE list_id = ?').all(list).map((row) => row.name), ['B'],
    'der fremde Haken bleibt - und kommt beim Zuruecknehmen nicht als Fremdkoerper zurueck');
  assert.equal(r.body.list_change.after, versionOf(list));
});

test('die Artikel-Routen antworten mit list_change: { list_id, before, after }', async () => {
  const list = await newList('Quittung');

  const added = await addItem(list, 'Brot');
  assert.deepEqual(added.list_change, { list_id: list, before: 0, after: versionOf(list) });
  assert.ok(added.list_change.after > added.list_change.before);

  const patched = await call('PATCH', `/shopping/items/${added.data.id}`, { is_checked: true });
  assert.equal(patched.body.list_change.list_id, list);
  assert.equal(patched.body.list_change.before, added.list_change.after, 'before ist der Stand vor DIESEM Schreibvorgang');
  assert.equal(patched.body.list_change.after, versionOf(list));

  const reordered = await call('PATCH', `/shopping/${list}/items/reorder`, { category: added.data.category, order: [added.data.id] });
  assert.equal(reordered.status, 200);
  assert.equal(reordered.body.list_change.before, patched.body.list_change.after);

  const cleared = await call('DELETE', `/shopping/${list}/items/checked`);
  assert.equal(cleared.body.deleted, 1);
  assert.equal(cleared.body.list_change.before, reordered.body.list_change.after);
  assert.equal(cleared.body.list_change.after, versionOf(list));

  const again = await addItem(list, 'Eier');
  const removed = await call('DELETE', `/shopping/items/${again.data.id}`);
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body.list_change, { list_id: list, before: again.list_change.after, after: versionOf(list) });
});

test('DELETE /shopping/items/:id: unbekannter Artikel bleibt 404', async () => {
  const r = await call('DELETE', '/shopping/items/999999');
  assert.equal(r.status, 404);
});

// --------------------------------------------------------------------------
// The price estimate is read from the purchase history (#3280)
// --------------------------------------------------------------------------
const patch = async (/** @type {number} */ id, /** @type {object} */ body) => {
  const r = await call('PATCH', `/shopping/items/${id}`, body);
  assert.equal(r.status, 200);
  return r.body;
};
const estimateOf = async (/** @type {number} */ listId, /** @type {number} */ itemId) => (await call('GET', `/shopping/${listId}/items`))
  .body.data.find((/** @type {{ id: number }} */ i) => i.id === itemId).estimated_price_cents;
/** Purchases of one second order by id; an older timestamp is not needed. */
async function buy(/** @type {number} */ listId, /** @type {string} */ name, /** @type {number} */ cents) {
  const { data } = await addItem(listId, name);
  const answer = await patch(data.id, { is_checked: true, price_cents: cents });
  return { id: data.id, answer };
}

test('a recorded, corrected, reopened or deleted purchase moves every list with an unpriced item of that name (#3280)', async () => {
  const shop = await newList('Buy');
  const other = await newList('Other');
  const priced = await newList('Own price');
  const unrelated = await newList('Unrelated');
  const waiting = (await addItem(other, 'quark')).data;
  const own = (await addItem(priced, 'Quark')).data;
  await patch(own.id, { price_cents: 500 });
  await addItem(unrelated, 'Quarkspeise');
  const still = () => [versionOf(priced), versionOf(unrelated)];
  const untouched = still();
  const moves = async (/** @type {string} */ why, /** @type {number | null} */ expected, /** @type {() => Promise<unknown>} */ write) => {
    const before = versionOf(other);
    await write();
    assert.ok(versionOf(other) > before, why);
    assert.equal(await estimateOf(other, waiting.id), expected, why);
  };

  /** @type {any} */
  let first;
  /** @type {any} */
  let second;
  await moves('recorded', 199, async () => { first = await buy(shop, 'QUARK', 199); });
  await moves('a later one', 249, async () => { second = await buy(shop, 'Quark', 249); });
  await moves('corrected', 299, () => patch(second.id, { price_cents: 299 }));
  await moves('reopened: the one before', 199, () => patch(second.id, { is_checked: false }));
  await moves('ticked again', 299, () => patch(second.id, { is_checked: true }));
  await moves('item deleted: the one before', 199, () => call('DELETE', `/shopping/items/${second.id}`));
  await moves('price removed: none left', null, () => patch(first.id, { price_cents: null }));

  assert.deepEqual(still(), untouched, 'an item with its own price or another name is not concerned');
});

test('a write that leaves the history as it was moves no other list (#3280)', async () => {
  const shop = await newList('Same');
  const other = await newList('Waits');
  await addItem(other, 'Reis');
  const { id } = await buy(shop, 'Reis', 120);
  const before = versionOf(other);
  await patch(id, { notes: 'only a note' });
  assert.equal((await call('DELETE', `/shopping/${shop}/items/checked`)).body.deleted, 1);
  await call('GET', `/shopping/${other}/items`);
  await call('GET', '/shopping/versions');
  assert.equal(versionOf(other), before, 'no reload for an unchanged history, none for reading');
});

test('every purchase trigger finds its items through the index, not by reading all lists (#3280)', () => {
  const triggers = /** @type {{ name: string, sql: string }[]} */ (db.prepare(
    "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'shopping_purchases'").all());
  assert.equal(triggers.length, 3);
  for (const { name, sql } of triggers) {
    const select = String(/SELECT DISTINCT[\s\S]*?(?=\s+ON CONFLICT)/.exec(sql)?.[0]).replace(/\b(NEW|OLD)\.item_name/g, "'Milch'");
    const plan = /** @type {{ detail: string }[]} */ (db.prepare(`EXPLAIN QUERY PLAN ${select}`).all()).map((step) => step.detail).join('; ');
    assert.match(plan, /SEARCH shopping_items USING (COVERING )?INDEX idx_shopping_items_unpriced_name/, `${name}: ${plan}`);
  }
});

test('the name is compared as the estimate compares it: ASCII case only (#3280)', async () => {
  const shop = await newList('Umlaut');
  const other = await newList('Umlaut 2');
  const lower = (await addItem(other, 'öl')).data;
  const before = versionOf(other);
  await buy(shop, 'Öl', 300);
  assert.equal(await estimateOf(other, lower.id), null);
  assert.equal(versionOf(other), before);
});

test('list_change says when the write moved the estimate of another row of the same list (#3280)', async () => {
  const list = await newList('Twice');
  const waiting = (await addItem(list, 'Tofu')).data;
  const { id, answer } = await buy(list, 'Tofu', 199);
  assert.equal(answer.list_change.estimates_moved, true, 'the first purchase');
  assert.equal((await patch(id, { price_cents: 299 })).list_change.estimates_moved, true, 'repriced');
  assert.equal((await patch(id, { notes: 'x' })).list_change.estimates_moved, undefined, 'nothing moved');
  assert.equal((await patch(waiting.id, { quantity: '2' })).list_change.estimates_moved, undefined);
  assert.equal((await call('DELETE', `/shopping/items/${id}`)).body.list_change.estimates_moved, true, 'deleted');
});

test('clearing checked items says so when it records a purchase another row waits for (#3280)', async () => {
  const list = await newList('Clear');
  await addItem(list, 'Senf');
  const { data } = await addItem(list, 'Senf');
  // Priced and ticked past the route, so the clear is what records it (import, sync).
  db.prepare('UPDATE shopping_items SET is_checked = 1, price_cents = 89 WHERE id = ?').run(data.id);
  const r = await call('DELETE', `/shopping/${list}/items/checked`);
  assert.equal(r.body.list_change.estimates_moved, true);
});

// --------------------------------------------------------------------------
// 4. Der Backfill der Migration
// --------------------------------------------------------------------------
test('v196: bestehende Listen bekommen beim Update ihre Zeile mit 0', () => {
  const V = MIGRATIONS.find((m) => m.version === 196);
  assert.ok(V, 'Migration v196 vorhanden');
  const old = new Database(join(tempDir('yuvomi-versions-'), 'db.sqlite'));
  old.exec(`
    CREATE TABLE shopping_lists (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);
    CREATE TABLE shopping_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      list_id INTEGER NOT NULL REFERENCES shopping_lists(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      -- Die Spalten, die der Update-Trigger vergleicht; ohne sie schluege
      -- schon CREATE TRIGGER fehl.
      quantity TEXT, category TEXT NOT NULL DEFAULT 'Sonstiges', is_checked INTEGER NOT NULL DEFAULT 0,
      notes TEXT, url TEXT, sort_order INTEGER NOT NULL DEFAULT 0, price_cents INTEGER, store_id INTEGER
    );
    CREATE TABLE shopping_item_tags (
      item_id INTEGER NOT NULL REFERENCES shopping_items(id) ON DELETE CASCADE,
      tag TEXT NOT NULL, tag_key TEXT NOT NULL, PRIMARY KEY (item_id, tag_key)
    );
    INSERT INTO shopping_lists (name) VALUES ('Supermarkt'), ('Baumarkt');
    INSERT INTO shopping_items (list_id, name) VALUES (1, 'Milch');
  `);
  old.exec(V.up);
  const rows = old.prepare('SELECT list_id, version FROM shopping_list_changes ORDER BY list_id').all();
  assert.deepEqual(rows, [{ list_id: 1, version: 0 }, { list_id: 2, version: 0 }],
    'jede Bestandsliste hat eine Zeile - sonst ginge ihre erste Aenderung als Ausgangsstand verloren');
  old.prepare('UPDATE shopping_items SET name = ? WHERE id = 1').run('Hafermilch');
  assert.equal(old.prepare('SELECT version FROM shopping_list_changes WHERE list_id = 1').get().version, 1);
  old.close();
});

// --------------------------------------------------------------------------
// Geplanter Laden (#2825)
// --------------------------------------------------------------------------
/** The shopping routes: '/' is the list collection. @param {string} m @param {string} p @param {unknown} [b] */
const shop = (m, p, b) => call(m, `/shopping${p === '/' ? '' : p}`, b);

test('planned_store_id (#2825): anlegen, aendern, leeren und validieren', async () => {
  const list = (await shop('POST', '/', { name: 'Planungsliste' })).body.data;
  const baker = (await shop('POST', '/stores', { name: 'Baecker Plan' })).body.data;
  const market = (await shop('POST', '/stores', { name: 'Supermarkt Plan' })).body.data;

  // POST mit planned_store_id (Ganzzahl)
  const created = await shop('POST', `/${list.id}/items`, { name: 'Broetchen', planned_store_id: baker.id });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.planned_store_id, baker.id);
  assert.equal(created.body.data.store_id, null, 'planned_store_id fliesst nicht in store_id');

  // POST mit Zifferntext
  const createdStr = await shop('POST', `/${list.id}/items`, { name: 'Brot', planned_store_id: String(baker.id) });
  assert.equal(createdStr.status, 201);
  assert.equal(createdStr.body.data.planned_store_id, baker.id);

  // POST mit unbekanntem oder ungueltigem Laden -> 400
  const badCreate = await shop('POST', `/${list.id}/items`, { name: 'Kuchen', planned_store_id: 999999 });
  assert.equal(badCreate.status, 400);
  assert.equal(badCreate.body.reason, 'shopping_store_not_found');
  assert.equal((await shop('POST', `/${list.id}/items`, { name: 'Kuchen', planned_store_id: 'abc' })).status, 400);

  // PATCH ohne planned_store_id laesst den Wert stehen
  const untouched = await shop('PATCH', `/items/${created.body.data.id}`, { quantity: '6' });
  assert.equal(untouched.status, 200);
  assert.equal(untouched.body.data.planned_store_id, baker.id);

  // PATCH mit neuem Laden erhoeht list_change.after (Trigger trg_shopping_items_change_au)
  const switched = await shop('PATCH', `/items/${created.body.data.id}`, { planned_store_id: market.id });
  assert.equal(switched.status, 200);
  assert.equal(switched.body.data.planned_store_id, market.id);
  assert.ok(switched.body.list_change.after > switched.body.list_change.before, 'Trigger zaehlt Aenderung an planned_store_id');

  // PATCH mit unbekanntem Laden -> 400
  const badPatch = await shop('PATCH', `/items/${created.body.data.id}`, { planned_store_id: 999999 });
  assert.equal(badPatch.status, 400);
  assert.equal(badPatch.body.reason, 'shopping_store_not_found');

  // PATCH mit null / '' leert planned_store_id
  const clearedNull = await shop('PATCH', `/items/${created.body.data.id}`, { planned_store_id: null });
  assert.equal(clearedNull.status, 200);
  assert.equal(clearedNull.body.data.planned_store_id, null);
  await shop('PATCH', `/items/${created.body.data.id}`, { planned_store_id: baker.id });
  const clearedEmpty = await shop('PATCH', `/items/${created.body.data.id}`, { planned_store_id: '' });
  assert.equal(clearedEmpty.status, 200);
  assert.equal(clearedEmpty.body.data.planned_store_id, null);
});

test('planned_store_id (#2825): landet nie in store_id oder shopping_purchases, bleibt bei Umzug und Duplizieren erhalten', async () => {
  const listA = (await shop('POST', '/', { name: 'Plan A' })).body.data;
  const listB = (await shop('POST', '/', { name: 'Plan B' })).body.data;
  const baker = (await shop('POST', '/stores', { name: 'Baecker Reinheit' })).body.data;

  const item = (await shop('POST', `/${listA.id}/items`, { name: 'Laugenbrezel', planned_store_id: baker.id })).body.data;
  assert.equal(item.planned_store_id, baker.id);
  assert.equal(item.store_id, null);

  // Abhaken mit Preis ohne store_id: Kaufhistorie hat store_id = null!
  const bought = await shop('PATCH', `/items/${item.id}`, { is_checked: 1, price_cents: 180 });
  assert.equal(bought.status, 200);
  assert.equal(bought.body.data.store_id, null, 'store_id bleibt leer');
  assert.equal(bought.body.data.planned_store_id, baker.id, 'planned_store_id bleibt erhalten');

  const hist = await shop('GET', '/price-history?name=Laugenbrezel');
  assert.equal(hist.body.data.length, 1);
  assert.equal(hist.body.data[0].store_id, null, 'Kaufhistorie bekommt nie planned_store_id');
  assert.equal(hist.body.data[0].store_name, null);

  // Duplizieren uebernimmt den Plan, aber keine Kauf-Tatsache
  const dup = (await shop('POST', `/${listA.id}/duplicate`, { name: 'Plan A Kopie' })).body.data;
  const dupItems = (await shop('GET', `/${dup.id}/items`)).body.data;
  assert.equal(dupItems.length, 1);
  assert.equal(dupItems[0].planned_store_id, baker.id, 'Duplikat behaelt den geplanten Laden');
  assert.equal(dupItems[0].store_id, null);

  // Umzug auf eine andere Liste behaelt planned_store_id
  const moved = await shop('PATCH', `/items/${item.id}`, { list_id: listB.id });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.data.planned_store_id, baker.id);

  // Laden loeschen setzt planned_store_id auf NULL (ON DELETE SET NULL)
  const del = await shop('DELETE', `/stores/${baker.id}`);
  assert.equal(del.status, 204);
  const after = (await shop('GET', `/${listB.id}/items`)).body.data.find((/** @type {{ id: number }} */ i) => i.id === item.id);
  assert.equal(after.planned_store_id, null);
});
