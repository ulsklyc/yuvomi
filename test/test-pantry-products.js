/**
 * Test: A household product above the stock batch (#1448, parts 1, 3 and 4)
 * Purpose: Migration 253 groups the existing batches into products by their
 *          own wording (trimmed, whitespace collapsed, case-insensitive, Unicode
 *          case included) and unit, with its own frozen grouping; the start of
 *          the server adopts batches an older version wrote without a product
 *          with the live grouping, and today both give the same products;
 *          every write path (create, full edit, partial PATCH, import from
 *          Shopping, demo seed) leaves no batch without a product; a renamed
 *          batch moves to another product and the old one stays.
 *          Part 3: migration 276 gives every product the highest minimum of
 *          its batches (frozen SQL), the adoption at start does the same for
 *          a product it creates, and the kitchen count reads low and out over
 *          the product, counting a product that needs attention once, and a
 *          product without batches only when it has a minimum (#2118); a
 *          rename takes the minimum along, and the product it leaves without
 *          batches keeps none, so the count stays where it was (#2118).
 *          Part 4: migration 288 carries the batch matches of v222 over to
 *          the household's product matches (a conflict keeps the most recently
 *          confirmed one and is counted in the log), keeps the old table, and
 *          is frozen; a move that empties a product takes its matches along.
 *          Migration 331 drops the old table after its release, with its
 *          index and trigger, and leaves the household matches as they were.
 *          The routes of part 4 are in test:recipe-pantry-match.
 *
 *          The migration runs through the real runner on a database migrated
 *          to v249, as an existing installation runs the update. The routes are
 *          the real routers. The seed is the real script on a throwaway file.
 * Run: npm run test:pantry-products
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import Database from 'better-sqlite3-multiple-ciphers';
import { tempDir } from './tmp-dir.js';

const dbmod = await import('../server/db.js');
const { default: pantryRouter } = await import('../server/routes/pantry.js');
const { default: shoppingRouter } = await import('../server/routes/shopping/index.ts');
const { default: kitchenRouter } = await import('../server/routes/kitchen.js');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const { productKey, assignPantryProduct } = await import('../server/services/pantry-products.js');
const db = dbmod.get();

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tmpDir = tempDir('yuvomi-pantry-products-');

// The real routers, for the write paths further down. Set up before the
// first test: a top-level await between the tests would let the runner finish
// the file early.
const USER = db.prepare(`
  INSERT INTO users (username, display_name, password_hash, role) VALUES ('owner', 'Owner', 'x', 'member')
`).run().lastInsertRowid;

const app = express();
app.use(express.json());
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
// At its real prefix: validateRequest() reads the operation from the mount (#2810).
app.use('/api/v1/kitchen', kitchenRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
// No idle timeout on the keep-alive sockets: the demo seed (spawnSync) and the
// synchronous migration tests block this process, server and fetch alike, for
// seconds. Past the default 5 s the server's timeout and the next request
// fall due in the same turn of the event loop, the request is written to a
// socket the server then closes, and fetch fails with ECONNRESET. With 0 the
// server never closes an idle socket; `after` closes them all.
server.keepAliveTimeout = 0;
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}`)));
test.after(() => {
  server.closeAllConnections();
  server.close();
});

async function call(method, path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
}

const productRow = (id) => db.prepare('SELECT * FROM pantry_products WHERE id = ?').get(id);
const productCount = () => db.prepare('SELECT COUNT(*) AS c FROM pantry_products').get().c;
const categories = db.prepare('SELECT name FROM shopping_categories ORDER BY sort_order').all().map((c) => c.name);

// --------------------------------------------------------------------------
// Helpers
// --------------------------------------------------------------------------

/** A database migrated up to `version`, with one member who entered the stock. */
function databaseAt(version) {
  const fresh = new Database(':memory:');
  fresh.pragma('foreign_keys = ON');
  dbmod.migrate(fresh, dbmod.MIGRATIONS.filter((m) => m.version <= version));
  fresh.prepare(`INSERT INTO users (id, username, display_name, password_hash) VALUES (1, 'a', 'A', 'x'), (2, 'b', 'B', 'x')`).run();
  return fresh;
}

/**
 * The stock of a household before migration 253: one row per batch, the
 * wording as people typed it. `created_at`/`updated_at` are explicit, because
 * "most recently updated" and "oldest" decide name, category and author.
 */
const LEGACY_ROWS = [
  // id, name, unit, category, created_by, created_at, updated_at
  [1, 'Milch', 'l', 'Milchprodukte', 2, '2026-01-01T08:00:00Z', '2026-01-05T08:00:00Z'],
  [2, 'MILCH', 'l', 'Getränke', 1, '2026-01-03T08:00:00Z', '2026-02-01T08:00:00Z'],
  [3, 'milch', 'pcs', 'Milchprodukte', 1, '2026-01-02T08:00:00Z', '2026-01-02T08:00:00Z'],
  [4, 'Öl', 'bottle', 'Sonstiges', 1, '2026-01-01T08:00:00Z', '2026-01-01T08:00:00Z'],
  [5, 'öl', 'bottle', 'Sonstiges', 1, '2026-01-04T08:00:00Z', '2026-01-04T08:00:00Z'],
  [6, '  Reis   Basmati ', 'kg', 'Sonstiges', 1, '2026-01-01T08:00:00Z', '2026-01-01T08:00:00Z'],
  [7, 'reis basmati', 'kg', 'Sonstiges', 1, '2026-01-02T08:00:00Z', '2026-01-02T08:00:00Z'],
  [8, 'Salz', '', 'Sonstiges', 1, '2026-01-01T08:00:00Z', '2026-01-01T08:00:00Z'],
  [9, 'salz', '', 'Sonstiges', 1, '2026-01-02T08:00:00Z', '2026-01-02T08:00:00Z'],
  [10, 'Salz', 'pcs', 'Sonstiges', 1, '2026-01-01T08:00:00Z', '2026-01-01T08:00:00Z'],
  [11, '   ', 'pcs', 'Sonstiges', 1, '2026-01-01T08:00:00Z', '2026-01-01T08:00:00Z'],
  [12, '', 'pcs', 'Sonstiges', 1, '2026-01-01T08:00:00Z', '2026-01-01T08:00:00Z'],
];

function insertLegacyRows(database) {
  const insert = database.prepare(`
    INSERT INTO pantry_items (id, name, quantity, unit, category, created_by, created_at, updated_at)
    VALUES (?, ?, 1, ?, ?, ?, ?, ?)
  `);
  for (const row of LEGACY_ROWS) insert.run(...row);
}

/** Batch id -> what its product says, for comparing two databases. */
function productOfEveryBatch(database) {
  return database.prepare(`
    SELECT pi.id AS batch, pp.name, pp.name_key, pp.unit, pp.category, pp.min_quantity, pp.created_by, pp.created_at, pp.updated_at
    FROM pantry_items pi LEFT JOIN pantry_products pp ON pp.id = pi.product_id
    ORDER BY pi.id
  `).all();
}

const batchIdsByProduct = (database) => database.prepare(`
  SELECT product_id, group_concat(id) AS ids FROM (SELECT id, product_id FROM pantry_items ORDER BY id)
  GROUP BY product_id ORDER BY MIN(id)
`).all().map((r) => r.ids);

const nullProducts = (database) => database.prepare('SELECT COUNT(*) AS c FROM pantry_items WHERE product_id IS NULL').get().c;

// --------------------------------------------------------------------------
// The key
// --------------------------------------------------------------------------

test('productKey: the household wording, trimmed, collapsed, case-insensitive; nothing left -> no key', () => {
  assert.equal(productKey('  Reis \t  Basmati '), 'reis basmati');
  assert.equal(productKey('Öl'), 'öl');
  assert.equal(productKey('ÄPFEL'), 'äpfel');
  assert.equal(productKey('   '), null);
  assert.equal(productKey(''), null);
  assert.equal(productKey(null), null);
});

// --------------------------------------------------------------------------
// Migration 253
// --------------------------------------------------------------------------

test('migration 253 groups the existing batches by wording and unit', () => {
  const legacy = databaseAt(252);
  insertLegacyRows(legacy);
  // The trap a SQL backfill would fall into: SQLite folds ASCII only.
  assert.notEqual(legacy.prepare("SELECT lower('Öl') AS k").get().k, 'öl');

  dbmod.migrate(legacy, dbmod.MIGRATIONS);

  assert.equal(nullProducts(legacy), 0, 'every batch belongs to a product');
  assert.deepEqual(batchIdsByProduct(legacy), [
    '1,2',   // Milch / MILCH, l: case
    '3',     // milch, pcs: same name, other unit
    '4,5',   // Öl / öl: Unicode case
    '6,7',   // "  Reis   Basmati " / "reis basmati": whitespace
    '8,9',   // Salz / salz with an empty unit: the empty unit is a unit
    '10',    // Salz, pcs
    '11',    // a name with nothing left: a product of its own
    '12',    // the same, and NOT joined with 11
  ]);
  assert.equal(legacy.prepare('SELECT COUNT(*) AS c FROM pantry_products').get().c, 8);

  const milk = legacy.prepare(`SELECT * FROM pantry_products WHERE name_key = 'milch' AND unit = 'l'`).get();
  assert.equal(milk.name, 'MILCH', 'name of the most recently updated batch');
  assert.equal(milk.category, 'Getränke', 'category of the most recently updated batch');
  assert.equal(milk.created_by, 2, 'author of the oldest batch');
  assert.equal(milk.created_at, '2026-01-01T08:00:00Z', 'the product exists since its oldest batch');

  const unnamed = legacy.prepare('SELECT name_key FROM pantry_products WHERE id IN (SELECT product_id FROM pantry_items WHERE id IN (11, 12))').all();
  assert.deepEqual(unnamed.map((p) => p.name_key), [null, null]);

  // The entry carries its own grouping: nothing live is called from it.
  const entry = dbmod.MIGRATIONS.find((m) => m.version === 253);
  assert.doesNotMatch(String(entry.afterUp), /groupBatchesIntoProducts|productKey|ingredientMatchKey|assignPantryProduct/);
});

test('migration 253 leaves updated_at of every batch alone and puts the trigger back', () => {
  const legacy = databaseAt(252);
  insertLegacyRows(legacy);
  dbmod.migrate(legacy, dbmod.MIGRATIONS);

  const stamps = legacy.prepare('SELECT id, updated_at FROM pantry_items ORDER BY id').all();
  assert.deepEqual(stamps.map((r) => r.updated_at), LEGACY_ROWS.map((r) => r[6]));

  const triggers = legacy.prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'pantry_items'`).all();
  assert.deepEqual(triggers.map((t) => t.name), ['trg_pantry_items_updated_at']);
  legacy.prepare('UPDATE pantry_items SET quantity = 2 WHERE id = 1').run();
  assert.notEqual(legacy.prepare('SELECT updated_at FROM pantry_items WHERE id = 1').get().updated_at, '2026-01-05T08:00:00Z');
});

test('pantry_products: unique per key and unit as stored, product_id cascades, the minimum is the last column (v276)', () => {
  const columns = db.prepare('PRAGMA table_info(pantry_products)').all().map((c) => c.name);
  assert.deepEqual(columns, ['id', 'name', 'name_key', 'unit', 'category', 'created_by', 'created_at', 'updated_at', 'min_quantity']);
  assert.ok(db.prepare('PRAGMA table_info(pantry_items)').all().some((c) => c.name === 'min_quantity'),
    'the batch column stays: no destructive change, the previous version still finds it');

  const fk = db.prepare('PRAGMA foreign_key_list(pantry_items)').all().find((f) => f.from === 'product_id');
  assert.equal(fk.table, 'pantry_products');
  assert.equal(fk.on_delete, 'CASCADE');

  db.prepare(`INSERT INTO pantry_products (name, name_key, unit) VALUES ('Tee', 'tee', 'pkg')`).run();
  assert.throws(
    () => db.prepare(`INSERT INTO pantry_products (name, name_key, unit) VALUES ('TEE', 'tee', 'pkg')`).run(),
    /UNIQUE/,
  );
  // The unit compares as stored: no folding of the unit.
  db.prepare(`INSERT INTO pantry_products (name, name_key, unit) VALUES ('Tee', 'tee', 'PKG')`).run();
  db.prepare(`DELETE FROM pantry_products WHERE name_key = 'tee'`).run();
});

// --------------------------------------------------------------------------
// The frozen grouping of migration 253 and the live grouping
// --------------------------------------------------------------------------

// Migration 253 carries its own frozen copy of key and grouping; the start of
// the server uses the live groupBatchesIntoProducts() with productKey. Today
// both must give the same products for the same rows. RED HERE MEANS the live
// grouping or ingredient-match-key.js changed. Do NOT touch migration 253: it
// stays what it did. Decide whether the change is meant; if the key changed,
// the stored name_key values follow the old rule and the writers would stop
// finding their products, which needs a migration of its own.
test('the frozen grouping of migration 253 and the live grouping agree today', () => {
  // Two batches of milk with different minimums, one oil with one (#1448, step 3).
  const withMinimums = (database) => {
    insertLegacyRows(database);
    // With the trigger resting, so updated_at stays what LEGACY_ROWS says.
    const trigger = database.prepare("SELECT sql FROM sqlite_master WHERE name = 'trg_pantry_items_updated_at'").get().sql;
    database.exec('DROP TRIGGER trg_pantry_items_updated_at');
    database.exec('UPDATE pantry_items SET min_quantity = 2 WHERE id = 1; UPDATE pantry_items SET min_quantity = 4 WHERE id = 2; UPDATE pantry_items SET min_quantity = 1 WHERE id = 5');
    database.exec(trigger);
  };
  const migrated = databaseAt(252);
  withMinimums(migrated);
  dbmod.migrate(migrated, dbmod.MIGRATIONS);

  // The same rows, written by an older version on an already migrated
  // database: product_id stays NULL, the start adopts them (live grouping).
  const newer = databaseAt(Infinity);
  withMinimums(newer);
  assert.equal(nullProducts(newer), LEGACY_ROWS.length);

  dbmod.adoptOrphanPantryBatches(newer);

  // Same products (name, key, unit, category, author, timestamps) per batch,
  // same membership, same number of products.
  assert.deepEqual(productOfEveryBatch(newer), productOfEveryBatch(migrated));
  assert.deepEqual(batchIdsByProduct(newer), batchIdsByProduct(migrated));
  const count = (database) => database.prepare('SELECT COUNT(*) AS c FROM pantry_products').get().c;
  assert.equal(count(newer), count(migrated));
  const minOf = (database, batch) => database.prepare('SELECT pp.min_quantity AS m FROM pantry_items pi JOIN pantry_products pp ON pp.id = pi.product_id WHERE pi.id = ?').get(batch).m;
  assert.equal(minOf(migrated, 1), 4, 'the highest minimum of the milk batches');
  assert.equal(minOf(migrated, 4), 1);
  assert.equal(minOf(migrated, 3), null);

  // The frozen key and the runtime key agree on every stored name.
  for (const batch of migrated.prepare('SELECT pi.name, pp.name_key FROM pantry_items pi JOIN pantry_products pp ON pp.id = pi.product_id').all()) {
    assert.equal(batch.name_key, productKey(batch.name), `key of "${batch.name}"`);
  }
});

// --------------------------------------------------------------------------
// Adoption at start
// --------------------------------------------------------------------------

test('adoption joins an existing product, creates a missing one, and a second run changes nothing', () => {
  const database = databaseAt(Infinity);
  const milk = database.prepare(`INSERT INTO pantry_items (name, unit, category, created_by) VALUES ('Milch', 'l', 'Milchprodukte', 1)`).run().lastInsertRowid;
  const milkProduct = assignPantryProduct(database, milk, { userId: 1 });

  database.prepare(`
    INSERT INTO pantry_items (id, name, unit, category, created_by, created_at, updated_at) VALUES
      (100, ' MILCH ', 'l', 'Getränke', 2, '2026-03-01T08:00:00Z', '2026-03-02T08:00:00Z'),
      (101, 'Brot', 'pcs', 'Backwaren', 2, '2026-03-01T08:00:00Z', '2026-03-01T08:00:00Z')
  `).run();

  dbmod.adoptOrphanPantryBatches(database);

  assert.equal(nullProducts(database), 0);
  assert.equal(database.prepare('SELECT product_id FROM pantry_items WHERE id = 100').get().product_id, milkProduct);
  const kept = database.prepare('SELECT name, category FROM pantry_products WHERE id = ?').get(milkProduct);
  assert.deepEqual({ ...kept }, { name: 'Milch', category: 'Milchprodukte' }, 'an existing product is joined as it is');
  const bread = database.prepare('SELECT pp.name, pp.unit FROM pantry_items pi JOIN pantry_products pp ON pp.id = pi.product_id WHERE pi.id = 101').get();
  assert.deepEqual({ ...bread }, { name: 'Brot', unit: 'pcs' });
  assert.equal(database.prepare('SELECT updated_at FROM pantry_items WHERE id = 100').get().updated_at, '2026-03-02T08:00:00Z');

  const before = database.prepare('SELECT * FROM pantry_products ORDER BY id').all();
  const batchesBefore = database.prepare('SELECT * FROM pantry_items ORDER BY id').all();
  dbmod.adoptOrphanPantryBatches(database);
  assert.deepEqual(database.prepare('SELECT * FROM pantry_products ORDER BY id').all(), before);
  assert.deepEqual(database.prepare('SELECT * FROM pantry_items ORDER BY id').all(), batchesBefore);
});

test('adoption that fails halfway leaves nothing behind: no product, no assignment, and the triggers are back', () => {
  // groupBatchesIntoProducts() drops the triggers of pantry_items for its run and
  // creates them again at the end. Without the transaction around it (withTx in
  // adoptOrphanPantryBatches), a failure in the middle would leave the first
  // product written and the triggers gone for good.
  const database = databaseAt(Infinity);
  database.prepare(`
    INSERT INTO pantry_items (id, name, unit, created_by) VALUES
      (100, 'Milch', 'l', 1),
      (101, 'Brot', 'pcs', 1)
  `).run();
  // The second group fails when its product is written; the first one is through by then.
  database.exec(`
    CREATE TRIGGER test_second_product_fails BEFORE INSERT ON pantry_products
    WHEN NEW.name = 'Brot'
    BEGIN SELECT RAISE(ABORT, 'the second product fails'); END
  `);
  const triggers = () => database.prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'pantry_items' ORDER BY name`).all().map((/** @type {{ name: string }} */ t) => t.name);
  const triggersBefore = triggers();
  assert.ok(triggersBefore.length > 0, 'control: pantry_items has triggers the run drops');
  const productsBefore = database.prepare('SELECT * FROM pantry_products ORDER BY id').all();
  const batchesBefore = database.prepare('SELECT * FROM pantry_items ORDER BY id').all();

  dbmod.adoptOrphanPantryBatches(database); // logs the failure and lets the start go on

  assert.deepEqual(database.prepare('SELECT * FROM pantry_products ORDER BY id').all(), productsBefore, 'the product of the first group is not left behind');
  assert.deepEqual(database.prepare('SELECT * FROM pantry_items ORDER BY id').all(), batchesBefore, 'no batch was assigned');
  assert.deepEqual(triggers(), triggersBefore, 'the dropped triggers are back');
  assert.equal(database.inTransaction, false);

  // Control: with the obstacle gone, the same stock is adopted.
  database.exec('DROP TRIGGER test_second_product_fails');
  dbmod.adoptOrphanPantryBatches(database);
  assert.equal(nullProducts(database), 0);
});

test('adoption re-homes a batch whose name or unit no longer matches its product', () => {
  const database = databaseAt(Infinity);
  const insert = database.prepare('INSERT INTO pantry_items (name, unit, created_by) VALUES (?, ?, 1)');
  const milk = insert.run('Milch', 'l').lastInsertRowid;
  const tea = insert.run('Tee', 'pkg').lastInsertRowid;
  const coffee = insert.run('Kaffee', 'pkg').lastInsertRowid;
  const sugar = insert.run('Zucker', 'kg').lastInsertRowid;
  for (const id of [milk, tea, coffee, sugar]) assignPantryProduct(database, id, { userId: 1 });
  const productOf = (id) => database.prepare('SELECT product_id FROM pantry_items WHERE id = ?').get(id).product_id;
  const teaProduct = productOf(tea);
  const coffeeProduct = productOf(coffee);
  const sugarProduct = productOf(sugar);

  // What an older version does: it writes the batch and knows no product.
  database.prepare(`UPDATE pantry_items SET name = ' TEE' WHERE id = ?`).run(coffee);
  database.prepare(`UPDATE pantry_items SET unit = 'g' WHERE id = ?`).run(sugar);
  const milkBefore = database.prepare('SELECT * FROM pantry_items WHERE id = ?').get(milk);
  const coffeeStamp = database.prepare('SELECT updated_at FROM pantry_items WHERE id = ?').get(coffee).updated_at;

  dbmod.adoptOrphanPantryBatches(database);

  assert.equal(productOf(coffee), teaProduct, 'renamed to the wording of another product: it joins that one');
  assert.notEqual(productOf(sugar), sugarProduct, 'another unit: another product');
  assert.equal(database.prepare('SELECT unit FROM pantry_products WHERE id = ?').get(productOf(sugar)).unit, 'g');
  assert.ok(database.prepare('SELECT 1 FROM pantry_products WHERE id = ?').get(coffeeProduct), 'the product left behind stays');
  assert.ok(database.prepare('SELECT 1 FROM pantry_products WHERE id = ?').get(sugarProduct), 'the product left behind stays');
  assert.deepEqual(database.prepare('SELECT * FROM pantry_items WHERE id = ?').get(milk), milkBefore, 'a matching batch is untouched');
  assert.equal(database.prepare('SELECT updated_at FROM pantry_items WHERE id = ?').get(coffee).updated_at, coffeeStamp);

  const before = database.prepare('SELECT * FROM pantry_products ORDER BY id').all();
  const batchesBefore = database.prepare('SELECT * FROM pantry_items ORDER BY id').all();
  dbmod.adoptOrphanPantryBatches(database);
  assert.deepEqual(database.prepare('SELECT * FROM pantry_products ORDER BY id').all(), before);
  assert.deepEqual(database.prepare('SELECT * FROM pantry_items ORDER BY id').all(), batchesBefore);
});

test('init() adopts and re-homes what an older version left, and a second start does nothing', async () => {
  const dbPath = join(tmpDir, 'adopt.db');
  const file = new Database(dbPath);
  file.pragma('foreign_keys = ON');
  dbmod.migrate(file, dbmod.MIGRATIONS);
  file.prepare(`INSERT INTO users (id, username, display_name, password_hash) VALUES (1, 'a', 'A', 'x')`).run();
  const tea = file.prepare(`INSERT INTO pantry_items (name, unit, created_by) VALUES ('Tee', 'pkg', 1)`).run().lastInsertRowid;
  const milk = file.prepare(`INSERT INTO pantry_items (name, unit, created_by) VALUES ('Milch', 'l', 1)`).run().lastInsertRowid;
  assignPantryProduct(file, tea, { userId: 1 });
  assignPantryProduct(file, milk, { userId: 1 });
  file.prepare(`INSERT INTO pantry_items (name, unit, created_by) VALUES ('Kaffee', 'pkg', 1), ('kaffee', 'pkg', 1)`).run();
  file.prepare(`UPDATE pantry_items SET name = 'tee' WHERE id = ?`).run(milk);
  file.prepare(`UPDATE pantry_items SET unit = 'pkg' WHERE id = ?`).run(milk);
  file.close();

  const previous = process.env.DB_PATH;
  process.env.DB_PATH = dbPath;
  const snapshot = (conn) => ({
    products: conn.prepare('SELECT * FROM pantry_products ORDER BY id').all(),
    batches: conn.prepare('SELECT * FROM pantry_items ORDER BY id').all(),
  });
  try {
    const started = await import('../server/db.js?adopt-at-start');
    let conn = started.get();
    let after;
    try {
      assert.equal(nullProducts(conn), 0);
      assert.deepEqual(batchIdsByProduct(conn), ['1,2', '3,4'], 'the renamed batch joined the tea, the coffee got a product');
      assert.equal(conn.prepare(`SELECT COUNT(*) AS c FROM pantry_products WHERE name_key = 'milch'`).get().c, 1, 'the milk product stays');
      after = snapshot(conn);
    } finally {
      conn.close();
    }
    const again = await import('../server/db.js?adopt-at-second-start');
    conn = again.get();
    try {
      assert.deepEqual(snapshot(conn), after, 'a second start changes nothing');
    } finally {
      conn.close();
    }
  } finally {
    process.env.DB_PATH = previous;
  }
});

test('init() on a newer database (DB_ALLOW_NEWER_SCHEMA) leaves the batches alone', async () => {
  const dbPath = join(tmpDir, 'newer.db');
  const file = new Database(dbPath);
  dbmod.migrate(file, dbmod.MIGRATIONS);
  file.prepare(`INSERT INTO users (id, username, display_name, password_hash) VALUES (1, 'a', 'A', 'x')`).run();
  file.prepare(`INSERT INTO pantry_items (name, unit, created_by) VALUES ('Kakao', 'pkg', 1)`).run();
  file.prepare(`INSERT INTO schema_migrations (version, description) VALUES (999999, 'from a newer version')`).run();
  file.close();

  const previous = { path: process.env.DB_PATH, allow: process.env.DB_ALLOW_NEWER_SCHEMA };
  process.env.DB_PATH = dbPath;
  process.env.DB_ALLOW_NEWER_SCHEMA = '1';
  try {
    const started = await import('../server/db.js?adopt-on-newer');
    const conn = started.get();
    try {
      assert.equal(nullProducts(conn), 1, 'this build is the older one; its rules may be outdated');
    } finally {
      conn.close();
    }
  } finally {
    process.env.DB_PATH = previous.path;
    if (previous.allow === undefined) delete process.env.DB_ALLOW_NEWER_SCHEMA;
    else process.env.DB_ALLOW_NEWER_SCHEMA = previous.allow;
  }
});

// --------------------------------------------------------------------------
// Every write path
// --------------------------------------------------------------------------


test('create: a batch joins the product of its wording and unit, or a new one', async () => {
  const first = await call('POST', '/pantry', { name: 'Hafermilch', quantity: 1, unit: 'l' });
  assert.equal(first.status, 201);
  assert.ok(first.body.data.product_id, 'the response carries product_id');
  const product = productRow(first.body.data.product_id);
  assert.equal(product.name_key, 'hafermilch');
  assert.equal(product.unit, 'l');
  assert.equal(product.created_by, USER);

  const second = await call('POST', '/pantry', { name: '  HAFERMILCH ', quantity: 2, unit: 'l' });
  assert.equal(second.body.data.product_id, first.body.data.product_id, 'same wording, same unit: same product');

  const other = await call('POST', '/pantry', { name: 'Hafermilch', quantity: 2, unit: 'pcs' });
  assert.notEqual(other.body.data.product_id, first.body.data.product_id, 'another unit: another product');

  const list = await call('GET', '/pantry');
  assert.ok(list.body.data.every((item) => Number.isInteger(item.product_id)), 'GET carries product_id on every item');
});

test('PATCH: the stepper leaves the product alone, a rename moves the batch and the old product stays', async () => {
  const keep = await call('POST', '/pantry', { name: 'Joghurt', quantity: 1, unit: 'jar' });
  const moved = await call('POST', '/pantry', { name: 'Joghurt', quantity: 3, unit: 'jar' });
  const yoghurt = moved.body.data.product_id;
  assert.equal(keep.body.data.product_id, yoghurt);
  const productsBefore = productCount();

  const step = await call('PATCH', `/pantry/${moved.body.data.id}`, { quantity: 2 });
  assert.equal(step.body.data.product_id, yoghurt);
  assert.equal(productCount(), productsBefore, 'the stepper creates no product');

  const renamed = await call('PATCH', `/pantry/${moved.body.data.id}`, { name: 'Skyr' });
  assert.notEqual(renamed.body.data.product_id, yoghurt, 'renaming a batch moves it to another product');
  assert.equal(productRow(renamed.body.data.product_id).name_key, 'skyr');
  assert.ok(productRow(yoghurt), 'the product it left stays');

  const skyr = renamed.body.data.product_id;
  const unit = await call('PATCH', `/pantry/${moved.body.data.id}`, { unit: 'pcs' });
  assert.notEqual(unit.body.data.product_id, skyr, 'a unit change moves it too');
  assert.ok(productRow(skyr), 'a product outlives its last batch');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM pantry_items WHERE product_id = ?').get(skyr).c, 0);

  const back = await call('PATCH', `/pantry/${moved.body.data.id}`, { name: 'joghurt', unit: 'jar' });
  assert.equal(back.body.data.product_id, yoghurt, 'back to the wording of an existing product: it joins that one');

  const category = categories.find((c) => c !== back.body.data.category);
  const recat = await call('PATCH', `/pantry/${moved.body.data.id}`, { category });
  assert.equal(recat.body.data.product_id, yoghurt);
  assert.equal(productRow(yoghurt).category, category, 'the category is written through to the product');
  assert.equal(productRow(yoghurt).name, 'Joghurt', 'a batch write does not rename the product');

  const caseOnly = await call('PATCH', `/pantry/${moved.body.data.id}`, { name: '  JOGHURT ' });
  assert.equal(caseOnly.body.data.product_id, yoghurt, 'a case or whitespace change keeps the batch in its product');
  assert.equal(productRow(yoghurt).name, 'Joghurt', 'and leaves the product name as it was');
});

test('PUT: a full edit moves the batch when name or unit change and keeps it otherwise', async () => {
  const created = await call('POST', '/pantry', { name: 'Mehl', quantity: 1, unit: 'kg' });
  const flour = created.body.data.product_id;
  const body = { ...created.body.data, quantity: 2 };

  const same = await call('PUT', `/pantry/${created.body.data.id}`, body);
  assert.equal(same.body.data.product_id, flour);

  const renamed = await call('PUT', `/pantry/${created.body.data.id}`, { ...body, name: 'Dinkelmehl' });
  assert.notEqual(renamed.body.data.product_id, flour);
  assert.ok(productRow(flour), 'the old product stays');
});

test('the category reaches the product only when a write changed it', async () => {
  const [first, second, third] = categories;
  const old = await call('POST', '/pantry', { name: 'Linsen', quantity: 1, unit: 'pkg', category: first });
  const fresh = await call('POST', '/pantry', { name: 'Linsen', quantity: 1, unit: 'pkg', category: second });
  const lentils = old.body.data.product_id;
  assert.equal(fresh.body.data.product_id, lentils);
  assert.equal(productRow(lentils).category, second, 'a new batch brings its category');

  // The edit form sends every field; only the expiry changed.
  const expiry = await call('PUT', `/pantry/${old.body.data.id}`, { ...old.body.data, expires_on: '2027-03-01' });
  assert.equal(expiry.status, 200);
  assert.equal(productRow(lentils).category, second, 'an expiry edit leaves the product category alone');

  await call('PATCH', `/pantry/${old.body.data.id}`, { category: first });
  assert.equal(productRow(lentils).category, second, 'a PATCH with the category the batch already has changes nothing');

  await call('PUT', `/pantry/${old.body.data.id}`, { ...old.body.data, category: third });
  assert.equal(productRow(lentils).category, third, 'an edit that changes the category writes it through');
});

test('import from Shopping: a new batch joins the product of its wording', async () => {
  // With its own best-before date: since R23 (D3) a batch without one takes in
  // an import of the same product, and this case is about a NEW batch.
  const existing = await call('POST', '/pantry', { name: 'Butter', quantity: 1, unit: 'pcs', location_id: null, expires_on: '2026-12-01' });
  const list = await call('POST', '/shopping', { name: 'Produkte' });
  const listId = list.body.data.id;
  const butter = await call('POST', `/shopping/${listId}/items`, { name: 'BUTTER' });
  const tea = await call('POST', `/shopping/${listId}/items`, { name: 'Pfefferminztee' });
  await call('PATCH', `/shopping/items/${butter.body.data.id}`, { is_checked: 1 });
  await call('PATCH', `/shopping/items/${tea.body.data.id}`, { is_checked: 1 });

  const imported = await call('POST', '/pantry/import-shopping', {
    list_id: listId,
    items: [
      // Another best-before date: a new batch, the same product.
      { shopping_item_id: butter.body.data.id, quantity: 1, unit: 'pcs', expires_on: '2027-01-10' },
      { shopping_item_id: tea.body.data.id, quantity: 1, unit: 'pkg' },
    ],
  });
  const { changes: _changes, ...counts } = imported.body.data;
  assert.deepEqual(counts, { added: 2, merged: 0, skipped: 0 });

  const butterRows = db.prepare(`SELECT product_id FROM pantry_items WHERE name IN ('Butter', 'BUTTER')`).all();
  assert.equal(butterRows.length, 2);
  assert.ok(butterRows.every((r) => r.product_id === existing.body.data.product_id));
  const teaRow = db.prepare(`SELECT product_id FROM pantry_items WHERE name = 'Pfefferminztee'`).get();
  assert.equal(productRow(teaRow.product_id).name_key, 'pfefferminztee');
});

test('no write path left a batch without a product', () => {
  assert.ok(db.prepare('SELECT COUNT(*) AS c FROM pantry_items').get().c >= 8, 'the writes above reached the database');
  assert.equal(nullProducts(db), 0);
});

// --------------------------------------------------------------------------
// Demo seed
// --------------------------------------------------------------------------

test('the demo seed gives every batch its product and wipes the products with the stock', () => {
  const dbPath = join(tmpDir, 'seed.db');
  const file = new Database(dbPath);
  dbmod.migrate(file, dbmod.MIGRATIONS);
  file.close();

  const seed = () => {
    // Der Seed liest `.env` wie der Server (#2114); ein leerer Wert hält einen
    // Schlüssel aus einer lokalen `.env` von dieser unverschlüsselten Datei fern.
    const run = spawnSync(process.execPath, [resolve(ROOT, 'scripts/seed-demo.js'), '--db', dbPath], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, DB_ENCRYPTION_KEY: '' },
    });
    assert.equal(run.status, 0, `seed-demo.js failed:\n${run.stderr}`);
  };
  const read = () => {
    const conn = new Database(dbPath, { readonly: true });
    try {
      return {
        batches: conn.prepare('SELECT COUNT(*) AS c FROM pantry_items').get().c,
        orphans: nullProducts(conn),
        products: conn.prepare('SELECT COUNT(*) AS c FROM pantry_products').get().c,
        keys: conn.prepare('SELECT pi.name, pp.name_key FROM pantry_items pi JOIN pantry_products pp ON pp.id = pi.product_id').all(),
        empty: conn.prepare('SELECT COUNT(*) AS c FROM pantry_products pp WHERE NOT EXISTS (SELECT 1 FROM pantry_items pi WHERE pi.product_id = pp.id)').get().c,
      };
    } finally {
      conn.close();
    }
  };

  seed();
  const first = read();
  assert.ok(first.batches > 10);
  assert.equal(first.orphans, 0);
  for (const row of first.keys) assert.equal(row.name_key, productKey(row.name));

  // A product the household had before seeding again: the seed wipes it with
  // the stock, it does not leave it behind without batches.
  const conn = new Database(dbPath);
  conn.prepare(`INSERT INTO pantry_products (name, name_key, unit) VALUES ('Leftover', 'leftover', 'pcs')`).run();
  conn.close();

  seed();
  const second = read();
  assert.equal(second.products, first.products, 'a second seed does not pile up products');
  assert.equal(second.orphans, 0);
  assert.equal(second.empty, 0, 'every seeded product has a batch');
});

// --------------------------------------------------------------------------
// Migration 276: the minimum moves to the product (#1448, step 3)
// --------------------------------------------------------------------------

/**
 * The migration of step 3, found by what it does, not by its number: from
 * #2118 on, whoever is merged first takes the next free number, so the number
 * may change on a rebase. The titles name today's.
 */
const MINIMUM_MIGRATION = dbmod.MIGRATIONS.find((m) => typeof m.up === 'string'
  && m.up.includes('ALTER TABLE pantry_products ADD COLUMN min_quantity REAL'));

test('migration 276 is found by what it does, exactly once, after the products of step 1', () => {
  assert.ok(MINIMUM_MIGRATION, 'the migration that adds pantry_products.min_quantity');
  assert.equal(dbmod.MIGRATIONS.filter((m) => typeof m.up === 'string'
    && m.up.includes('ALTER TABLE pantry_products ADD COLUMN min_quantity')).length, 1);
  assert.ok(MINIMUM_MIGRATION.version > 253, 'after migration 253, which creates pantry_products');
});

/** A database just before migration 276, with products and batches written as step 1 left them. */
function databaseWithMinimums() {
  const database = databaseAt(MINIMUM_MIGRATION.version - 1);
  const product = database.prepare(`
    INSERT INTO pantry_products (id, name, name_key, unit, created_at, updated_at)
    VALUES (?, ?, ?, ?, '2026-01-01T08:00:00Z', '2026-01-02T08:00:00Z')
  `);
  product.run(1, 'Milch', 'milch', 'l');         // batches with 2, 5 and none: 5
  product.run(2, 'Reis', 'reis', 'kg');          // batches without a minimum: NULL
  product.run(3, 'Zahnpasta', 'zahnpasta', 'pcs'); // no batch at all: NULL
  product.run(4, 'Salz', 'salz', 'pcs');         // one batch with 0: 0, not NULL
  const batch = database.prepare('INSERT INTO pantry_items (name, unit, quantity, min_quantity, product_id, updated_at) VALUES (?, ?, 1, ?, ?, ?)');
  batch.run('Milch', 'l', 2, 1, '2026-01-03T08:00:00Z');
  batch.run('Milch', 'l', 5, 1, '2026-01-03T08:00:00Z');
  batch.run('Milch', 'l', null, 1, '2026-01-03T08:00:00Z');
  batch.run('Reis', 'kg', null, 2, '2026-01-03T08:00:00Z');
  batch.run('Salz', 'pcs', 0, 4, '2026-01-03T08:00:00Z');
  return database;
}

test('migration 276 gives every product the highest minimum of its batches, NULL without one', () => {
  const database = databaseWithMinimums();
  dbmod.migrate(database, dbmod.MIGRATIONS);
  const mins = Object.fromEntries(database.prepare('SELECT id, min_quantity FROM pantry_products ORDER BY id').all().map((r) => [r.id, r.min_quantity]));
  assert.deepEqual(mins, { 1: 5, 2: null, 3: null, 4: 0 },
    'milk 2/5/none -> 5 (warns early rather than late); rice without minimums and the product without batches stay NULL; 0 stays 0');
  // The batch column stays as it was (no destructive change).
  assert.deepEqual(database.prepare("SELECT min_quantity AS m FROM pantry_items WHERE name = 'Milch' ORDER BY id").all().map((r) => r.m), [2, 5, null]);
});

test('migration 276 leaves updated_at of every product alone and puts the trigger back', () => {
  const database = databaseWithMinimums();
  dbmod.migrate(database, dbmod.MIGRATIONS);
  assert.deepEqual(database.prepare('SELECT DISTINCT updated_at FROM pantry_products').all().map((r) => r.updated_at), ['2026-01-02T08:00:00Z']);
  assert.deepEqual(database.prepare('SELECT DISTINCT updated_at FROM pantry_items').all().map((r) => r.updated_at), ['2026-01-03T08:00:00Z']);
  const triggers = database.prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'pantry_products'`).all();
  assert.deepEqual(triggers.map((t) => t.name), ['trg_pantry_products_updated_at']);
  database.prepare('UPDATE pantry_products SET min_quantity = 7 WHERE id = 1').run();
  assert.notEqual(database.prepare('SELECT updated_at FROM pantry_products WHERE id = 1').get().updated_at, '2026-01-02T08:00:00Z',
    'an edit after the migration stamps again');
});

test('migration 276 is frozen SQL: no runtime code, nothing imported', () => {
  const entry = MINIMUM_MIGRATION;
  assert.equal(typeof entry.up, 'string', 'plain SQL');
  assert.equal(entry.afterUp, undefined, 'no JS step');
  assert.match(entry.up, /ALTER TABLE pantry_products ADD COLUMN min_quantity REAL;/);
  assert.match(entry.up, /SELECT MAX\(pi\.min_quantity\) FROM pantry_items pi WHERE pi\.product_id = pantry_products\.id/);
  assert.doesNotMatch(entry.up, /DROP TABLE|DROP COLUMN/, 'the batch column stays');
});

test('adoption at start: a product it creates takes the highest minimum of its batches, a joined one keeps its own', () => {
  const database = databaseAt(Infinity);
  const milk = database.prepare(`INSERT INTO pantry_items (name, unit, created_by) VALUES ('Milch', 'l', 1)`).run().lastInsertRowid;
  const milkProduct = assignPantryProduct(database, milk, { userId: 1 });
  database.prepare('UPDATE pantry_products SET min_quantity = 1 WHERE id = ?').run(milkProduct);
  // An older version writes the minimum on the batch and knows no product.
  database.prepare(`
    INSERT INTO pantry_items (id, name, unit, min_quantity, created_by) VALUES
      (200, 'milch', 'l', 9, 1),
      (201, 'Brot', 'pcs', 2, 1),
      (202, 'brot', 'pcs', 3, 1),
      (203, 'Tee', 'pkg', NULL, 1)
  `).run();

  dbmod.adoptOrphanPantryBatches(database);
  const minOf = (batch) => database.prepare('SELECT pp.min_quantity AS m FROM pantry_items pi JOIN pantry_products pp ON pp.id = pi.product_id WHERE pi.id = ?').get(batch).m;
  assert.equal(minOf(200), 1, 'an existing product is joined as it is, its minimum included');
  assert.equal(minOf(201), 3, 'a new product: the highest of its batches');
  assert.equal(minOf(203), null);
});

// --------------------------------------------------------------------------
// The kitchen count over products (#1448, step 3)
// --------------------------------------------------------------------------

const TODAY = '2026-10-20';
async function kitchen() {
  const r = await call('GET', `/api/v1/kitchen/summary?today=${TODAY}`);
  assert.equal(r.status, 200);
  return r.body.data.pantry;
}
function resetStock() {
  db.prepare('DELETE FROM pantry_items').run();
  db.prepare('DELETE FROM pantry_products').run();
}
const post = (body) => call('POST', '/pantry', body).then((r) => r.body.data);

test('kitchen: low and out are read over the product total, not per batch', async () => {
  resetStock();
  // Toothpaste: 1 in the bathroom, 8 in the attic, minimum 3: the household has 9.
  await post({ name: 'Zahnpasta', quantity: 1, min_quantity: 3 });
  await post({ name: 'Zahnpasta', quantity: 8 });
  assert.deepEqual(await kitchen(), { attention: 0, expired: 0, low: 0, out: 0 }, 'not low: 9 > 3');

  // Milk 1 l + 1 l + 2 l against a minimum of 5: the product is low, once.
  await post({ name: 'Milch', unit: 'l', quantity: 1, min_quantity: 5 });
  await post({ name: 'Milch', unit: 'l', quantity: 1 });
  const big = await post({ name: 'Milch', unit: 'l', quantity: 2 });
  assert.deepEqual(await kitchen(), { attention: 1, expired: 0, low: 1, out: 0 });

  // The boundary: total = minimum is low (as pantryStockStatus says).
  await call('PATCH', `/pantry/${big.id}`, { quantity: 3 });
  assert.equal((await kitchen()).low, 1, '5 <= 5 is low');
  await call('PATCH', `/pantry/${big.id}`, { quantity: 3.01 });
  assert.equal((await kitchen()).low, 0, '5.01 is not');

  // Out: every batch at 0, and a product whose last batch is gone.
  resetStock();
  const a = await post({ name: 'Mehl', unit: 'kg', quantity: 0, min_quantity: 1 });
  await post({ name: 'Mehl', unit: 'kg', quantity: 0 });
  const soap = await post({ name: 'Seife', quantity: 1, min_quantity: 2 });
  await call('DELETE', `/pantry/${soap.id}`);
  const salt = await post({ name: 'Salz', quantity: 1 });
  await call('DELETE', `/pantry/${salt.id}`);
  assert.deepEqual(await kitchen(), { attention: 2, expired: 0, low: 0, out: 2 },
    'flour (two empty batches) is one product out; soap without batches and with a minimum is out; '
    + 'salt without batches and without a minimum is not (#2118, point 3)');
  // A minimum of 0 is no minimum here (hasPantryMinimum); a batch at 0 is out without one.
  db.prepare("UPDATE pantry_products SET min_quantity = 0 WHERE name = 'Salz'").run();
  assert.equal((await kitchen()).out, 2, 'salt with a minimum of 0 still is not');
  db.prepare("UPDATE pantry_products SET min_quantity = 1 WHERE name = 'Salz'").run();
  assert.deepEqual(await kitchen(), { attention: 3, expired: 0, low: 0, out: 3 }, 'with a minimum of 1 it is');
  const pepper = await post({ name: 'Pfeffer', quantity: 0 });
  assert.equal((await kitchen()).out, 4, 'a batch at 0 is out with or without a minimum');
  assert.ok(a && pepper);
});

test('kitchen: a total of decimal batches is compared as shown, not with the noise of the sum', async () => {
  resetStock();
  // 0.1 + 0.2 is 0.30000000000000004: above the minimum of 0.3 only in floating point.
  await post({ name: 'Safran', unit: 'g', quantity: 0.1, min_quantity: 0.3 });
  await post({ name: 'Safran', unit: 'g', quantity: 0.2 });
  assert.deepEqual(await kitchen(), { attention: 1, expired: 0, low: 1, out: 0 });
});

test('kitchen: a product that is low and has an expired batch is ONE item needing attention, not two', async () => {
  resetStock();
  // Milk: low over its total (4 <= 5) and one batch expired yesterday.
  await post({ name: 'Milch', unit: 'l', quantity: 1, min_quantity: 5, expires_on: '2026-10-19' });
  await post({ name: 'Milch', unit: 'l', quantity: 1 });
  await post({ name: 'Milch', unit: 'l', quantity: 2 });
  const one = await kitchen();
  assert.deepEqual(one, { attention: 1, expired: 1, low: 1, out: 0 },
    'expired counts the batch, low the product, attention the product once');

  // Passata: two expired batches of one product, plenty in stock: one item.
  await post({ name: 'Passata', unit: 'can', quantity: 3, expires_on: '2026-10-01' });
  await post({ name: 'Passata', unit: 'can', quantity: 3, expires_on: '2026-10-10' });
  assert.deepEqual(await kitchen(), { attention: 2, expired: 3, low: 1, out: 0 },
    'two expired batches of one product are one item needing attention; expired still names three batches');

  // An expired batch of a product that is not low, and an empty product with a
  // minimum: each one. An empty product without a minimum is nothing (#2118).
  await post({ name: 'Joghurt', unit: 'jar', quantity: 2, expires_on: '2026-10-18' });
  const soap = await post({ name: 'Seife', quantity: 1, min_quantity: 1 });
  await call('DELETE', `/pantry/${soap.id}`);
  const salt = await post({ name: 'Salz', quantity: 1 });
  await call('DELETE', `/pantry/${salt.id}`);
  assert.deepEqual(await kitchen(), { attention: 4, expired: 4, low: 1, out: 1 });

  // Counter-proof: soon is not attention, and a fresh batch of milk lifts it out of low.
  await post({ name: 'Brot', quantity: 1, expires_on: '2026-10-22' });
  await post({ name: 'Milch', unit: 'l', quantity: 2 });
  assert.deepEqual(await kitchen(), { attention: 4, expired: 4, low: 0, out: 1 },
    'milk is no longer low but still has its expired batch: still one item');
});

/** The products by name: their minimum and how many batches they hold. */
function productsByName() {
  return Object.fromEntries(db.prepare(`
    SELECT p.name, p.min_quantity AS min, COUNT(pi.id) AS batches
    FROM pantry_products p LEFT JOIN pantry_items pi ON pi.product_id = p.id
    GROUP BY p.id
  `).all().map(({ name, min, batches }) => [name, { min, batches }]));
}

test('#2118: "Milch", 3 l, minimum 2, renamed to "Vollmilch" in a PUT without the field: the minimum moves along', async () => {
  resetStock();
  const milk = await post({ name: 'Milch', unit: 'l', quantity: 3, min_quantity: 2 });
  assert.deepEqual(await kitchen(), { attention: 0, expired: 0, low: 0, out: 0 });

  const r = await call('PUT', `/pantry/${milk.id}`, { name: 'Vollmilch', unit: 'l', quantity: 3 });
  assert.equal(r.status, 200);
  assert.deepEqual(productsByName(), {
    Milch: { min: null, batches: 0 },
    Vollmilch: { min: 2, batches: 1 },
  }, 'Vollmilch, created by the move, has the minimum; Milch, left without batches, keeps none');
  assert.equal(r.body.data.min_quantity, 2);

  // Decided in review: a rename leaves the count where it was. Milch stays,
  // with 0 batches and no minimum, counts nothing and can still be deleted.
  assert.deepEqual(await kitchen(), { attention: 0, expired: 0, low: 0, out: 0 });
  const left = db.prepare("SELECT id FROM pantry_products WHERE name = 'Milch'").get();
  assert.equal((await call('DELETE', `/pantry/products/${left.id}`)).status, 204);
  assert.deepEqual(await kitchen(), { attention: 0, expired: 0, low: 0, out: 0 });
});

test('#2118: renaming an item with a minimum leaves /kitchen/summary as it was, by name and by unit', async () => {
  resetStock();
  // Running low (1 l against 2), so the count has something to keep.
  const milk = await post({ name: 'Milch', unit: 'l', quantity: 1, min_quantity: 2 });
  const before = await kitchen();
  assert.deepEqual(before, { attention: 1, expired: 0, low: 1, out: 0 });

  await call('PUT', `/pantry/${milk.id}`, { name: 'Vollmilch', unit: 'l', quantity: 1 });
  assert.deepEqual(await kitchen(), before, 'Vollmilch is low where Milch was; Milch, left empty, is not out');
  assert.deepEqual(productsByName(), {
    Milch: { min: null, batches: 0 },
    Vollmilch: { min: 2, batches: 1 },
  }, 'the source has no minimum, the target has it');

  // A changed unit is a move too (PATCH): "Vollmilch, l" is left empty.
  await call('PATCH', `/pantry/${milk.id}`, { unit: 'pcs' });
  assert.deepEqual(await kitchen(), before);
  const byUnit = db.prepare(`
    SELECT unit, min_quantity AS min FROM pantry_products WHERE name = 'Vollmilch' ORDER BY unit
  `).all();
  assert.deepEqual(byUnit, [{ unit: 'l', min: null }, { unit: 'pcs', min: 2 }]);
});

test('#2118: a move into an existing product keeps that product\'s own minimum, one without takes the minimum along', async () => {
  resetStock();
  // Oat milk has a minimum of its own; milk joins it and is left empty.
  await post({ name: 'Hafermilch', unit: 'l', quantity: 4, min_quantity: 5 });
  const milk = await post({ name: 'Milch', unit: 'l', quantity: 3, min_quantity: 2 });
  assert.deepEqual(await kitchen(), { attention: 1, expired: 0, low: 1, out: 0 }, 'oat milk: 4 l against 5');
  await call('PUT', `/pantry/${milk.id}`, { name: 'Hafermilch', unit: 'l', quantity: 3 });
  assert.deepEqual(productsByName(), {
    Hafermilch: { min: 5, batches: 2 },
    Milch: { min: null, batches: 0 },
  }, 'oat milk keeps its 5, milk keeps none');
  assert.deepEqual(await kitchen(), { attention: 0, expired: 0, low: 0, out: 0 }, 'oat milk: 7 l against 5');

  // Tea has no minimum; green tea joins it and is left empty: tea takes 3.
  resetStock();
  await post({ name: 'Tee', unit: 'pkg', quantity: 1 });
  const green = await post({ name: 'Grüntee', unit: 'pkg', quantity: 1, min_quantity: 3 });
  const before = await kitchen();
  assert.deepEqual(before, { attention: 1, expired: 0, low: 1, out: 0 });
  await call('PATCH', `/pantry/${green.id}`, { name: 'Tee' });
  assert.deepEqual(productsByName(), {
    Grüntee: { min: null, batches: 0 },
    Tee: { min: 3, batches: 2 },
  });
  assert.deepEqual(await kitchen(), before, 'tea, 2 against 3, is low where green tea was');
});

test('#2118: a product that keeps other batches keeps its minimum when one of them moves', async () => {
  resetStock();
  const rice = await post({ name: 'Reis', unit: 'kg', quantity: 1, min_quantity: 2 });
  const second = await post({ name: 'Reis', unit: 'kg', quantity: 2 });
  assert.deepEqual(await kitchen(), { attention: 0, expired: 0, low: 0, out: 0 }, '3 kg against 2');

  // Renamed: rice keeps its 2 and its first batch (1 kg, low); basmati,
  // created by the move, takes a copy (2 kg against 2, low).
  await call('PUT', `/pantry/${second.id}`, { name: 'Basmati', unit: 'kg', quantity: 2 });
  assert.deepEqual(productsByName(), {
    Basmati: { min: 2, batches: 1 },
    Reis: { min: 2, batches: 1 },
  });
  assert.deepEqual(await kitchen(), { attention: 2, expired: 0, low: 2, out: 0 });

  // The unit path: a third batch moves to "Reis, g", rice in kg keeps its 2.
  const third = await post({ name: 'Reis', unit: 'kg', quantity: 5 });
  await call('PATCH', `/pantry/${third.id}`, { unit: 'g' });
  const kg = db.prepare("SELECT min_quantity AS m FROM pantry_products WHERE name = 'Reis' AND unit = 'kg'").get().m;
  assert.equal(kg, 2, 'rice in kg still has its first batch and keeps its minimum');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pantry_items WHERE product_id = (SELECT product_id FROM pantry_items WHERE id = ?)').get(rice.id).n, 1);
});

test('kitchen: a batch without a product (an older version wrote it) counts for itself', async () => {
  resetStock();
  db.prepare(`INSERT INTO pantry_items (name, quantity, min_quantity, expires_on) VALUES ('Alt', 1, 2, '2026-01-01')`).run();
  assert.deepEqual(await kitchen(), { attention: 1, expired: 1, low: 1, out: 0 });
  resetStock();
});

// --------------------------------------------------------------------------
// Migration 288: recipe matches move to the household product (#1448, step 4)
// --------------------------------------------------------------------------

/**
 * The migration of step 4, found by what it does, not by its number: the next
 * free number may change on a rebase. The titles name today's.
 */
/** @type {any} */
const MATCH_MIGRATION = dbmod.MIGRATIONS.find((m) => typeof m.up === 'string'
  && m.up.includes('CREATE TABLE IF NOT EXISTS pantry_product_matches'));

test('migration 288 is found by what it does, exactly once, after the minimum of step 3', () => {
  assert.ok(MATCH_MIGRATION, 'the migration that creates pantry_product_matches');
  assert.equal(dbmod.MIGRATIONS.filter((m) => typeof m.up === 'string'
    && m.up.includes('CREATE TABLE IF NOT EXISTS pantry_product_matches')).length, 1);
  assert.ok(MINIMUM_MIGRATION, 'the migration of step 3');
  assert.ok(MATCH_MIGRATION.version > MINIMUM_MIGRATION.version, 'after migration 276, and so after 222 and 253');
  assert.equal(typeof MATCH_MIGRATION.afterUp, 'function', 'the carry-over is a JS step');
});

/**
 * A database just before migration 288, as part 3 left it: products with
 * batches, recipes and the batch matches of v222. Timestamps are explicit,
 * because "most recently confirmed" decides a conflict.
 */
function databaseWithBatchMatches() {
  const database = databaseAt(MATCH_MIGRATION.version - 1);
  const product = database.prepare('INSERT INTO pantry_products (id, name, name_key, unit) VALUES (?, ?, ?, ?)');
  product.run(1, 'Weizenmehl', 'weizenmehl', 'kg');
  product.run(2, 'Dinkelmehl', 'dinkelmehl', 'kg');
  product.run(3, 'Milch', 'milch', 'l');
  product.run(4, 'Zucker', 'zucker', 'kg');
  product.run(5, 'Tee', 'tee', 'pkg');
  const batch = database.prepare('INSERT INTO pantry_items (id, name, unit, quantity, product_id) VALUES (?, ?, ?, 1, ?)');
  batch.run(10, 'Weizenmehl', 'kg', 1);
  batch.run(11, 'Dinkelmehl', 'kg', 2);
  batch.run(12, 'Milch', 'l', 3); // the fridge
  batch.run(13, 'milch', 'l', 3); // the garage
  batch.run(14, 'Zucker', 'kg', 4);
  // Two batches an older version wrote without a product: one whose wording
  // has a product, one whose wording has none yet.
  batch.run(15, ' TEE ', 'pkg', null);
  batch.run(16, 'Kakao', 'g', null);
  const recipe = database.prepare('INSERT INTO recipes (id, title, created_by) VALUES (?, ?, 1)');
  for (const [id, title] of [[1, 'Brot'], [2, 'Kuchen'], [3, 'Waffeln'], [4, 'Fruehstueck']]) recipe.run(id, title);
  const match = database.prepare(`
    INSERT INTO recipe_ingredient_pantry_matches (recipe_id, ingredient_key, pantry_item_id, confirmed_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  // "mehl": Brot says wheat, Kuchen says spelt (confirmed last), Waffeln says
  // wheat again but before Kuchen: spelt is kept, one wording in conflict.
  match.run(1, 'mehl', 10, 1, '2026-01-01T08:00:00Z', '2026-01-01T08:00:00Z');
  match.run(2, 'mehl', 11, 2, '2026-01-02T08:00:00Z', '2026-03-01T08:00:00Z');
  match.run(3, 'mehl', 10, 1, '2026-01-03T08:00:00Z', '2026-02-01T08:00:00Z');
  // "milch": two recipes, two batches of ONE product: no conflict. The row that
  // is not kept was created first: the household match is as old as that one.
  match.run(1, 'milch', 12, 1, '2026-01-03T08:00:00Z', '2026-01-05T08:00:00Z');
  match.run(2, 'milch', 13, 2, '2026-01-04T08:00:00Z', '2026-01-06T08:00:00Z');
  match.run(2, 'zucker', 14, 2, '2026-01-07T08:00:00Z', '2026-01-07T08:00:00Z');
  match.run(4, 'tee', 15, 1, '2026-01-08T08:00:00Z', '2026-01-08T08:00:00Z');
  match.run(4, 'kakao', 16, 1, '2026-01-09T08:00:00Z', '2026-01-09T08:00:00Z');
  // An empty wording (v222 had no CHECK): no wording, left out and not counted.
  match.run(3, '', 14, 1, '2026-01-10T08:00:00Z', '2026-01-10T08:00:00Z');
  return database;
}

/**
 * Run the real runner from v287 on, with the log lines captured.
 * @param {any} database
 * @param {number} [upTo] the last version to run; all of them when left out
 */
function migrateCapturingLog(database, upTo = Infinity) {
  const info = console.info;
  /** @type {string[]} */
  const lines = [];
  console.info = (...args) => { lines.push(args.join(' ')); };
  try {
    dbmod.migrate(database, dbmod.MIGRATIONS.filter((m) => m.version <= upTo));
  } finally {
    console.info = info;
  }
  return lines;
}

const householdMatchesOf = (/** @type {any} */ database) => Object.fromEntries(database.prepare(`
  SELECT ingredient_key, product_id, confirmed_by, created_at, updated_at FROM pantry_product_matches ORDER BY ingredient_key
`).all().map((/** @type {any} */ { ingredient_key: key, ...rest }) => [key, rest]));

test('migration 288 carries every batch match over to its product; a conflict keeps the most recently confirmed one', () => {
  const database = databaseWithBatchMatches();
  migrateCapturingLog(database);
  assert.deepEqual(householdMatchesOf(database), {
    mehl: { product_id: 2, confirmed_by: 2, created_at: '2026-01-02T08:00:00Z', updated_at: '2026-03-01T08:00:00Z' },
    milch: { product_id: 3, confirmed_by: 2, created_at: '2026-01-03T08:00:00Z', updated_at: '2026-01-06T08:00:00Z' },
    tee: { product_id: 5, confirmed_by: 1, created_at: '2026-01-08T08:00:00Z', updated_at: '2026-01-08T08:00:00Z' },
    zucker: { product_id: 4, confirmed_by: 2, created_at: '2026-01-07T08:00:00Z', updated_at: '2026-01-07T08:00:00Z' },
  }, 'mehl: spelt, confirmed last (Kuchen, March), beats wheat twice; milch: one product for both batches, '
    + 'kept from Kuchen (updated last) but as old as Brot\'s earlier confirmation; the empty wording is left out; tee: the batch without a product found its product by wording and unit; '
    + 'kakao: a batch without a product and no product of that wording is not carried');
});

test('migration 288 logs how many matches it carried, how many wordings had a conflict and how many it could not carry', () => {
  const lines = migrateCapturingLog(databaseWithBatchMatches());
  const line = lines.find((l) => l.includes('household product match'));
  assert.ok(line, `no log line of the carry-over in ${JSON.stringify(lines)}`);
  assert.match(line, /Found 8 recipe match\(es\); carried 7 of them over to 4 household product match\(es\)/,
    'the empty wording is not found; kakao is found and not carried: 7 + 1 = 8');
  assert.match(line, /; 1 wording\(s\) named different products in different recipes and kept the most recently confirmed one/);
  assert.match(line, /; 1 match\(es\) of a batch without a product were not carried over/);
});

test('migration 288: within the same second the row inserted later wins, and an installation without matches logs nothing', () => {
  const database = databaseAt(MATCH_MIGRATION.version - 1);
  database.prepare("INSERT INTO pantry_products (id, name, name_key, unit) VALUES (1, 'A', 'a', 'pcs'), (2, 'B', 'b', 'pcs')").run();
  database.prepare("INSERT INTO pantry_items (id, name, unit, product_id) VALUES (1, 'A', 'pcs', 1), (2, 'B', 'pcs', 2)").run();
  database.prepare("INSERT INTO recipes (id, title, created_by) VALUES (1, 'x', 1), (2, 'y', 1)").run();
  database.prepare(`
    INSERT INTO recipe_ingredient_pantry_matches (recipe_id, ingredient_key, pantry_item_id, created_at, updated_at) VALUES
      (2, 'salz', 2, '2026-01-01T08:00:00Z', '2026-01-01T08:00:00Z'),
      (1, 'salz', 1, '2026-01-01T08:00:00Z', '2026-01-01T08:00:00Z')
  `).run();
  migrateCapturingLog(database);
  assert.equal(householdMatchesOf(database).salz.product_id, 1, 'the row inserted later into the old table wins a tie');

  const empty = databaseAt(MATCH_MIGRATION.version - 1);
  const lines = migrateCapturingLog(empty);
  assert.equal(lines.filter((l) => l.includes('household product match')).length, 0);
  assert.deepEqual(householdMatchesOf(empty), {});
});

test('migration 288 keeps the old table as it was, and a product that loses its last batch afterwards keeps its match', () => {
  const database = databaseWithBatchMatches();
  const before = database.prepare('SELECT * FROM recipe_ingredient_pantry_matches ORDER BY rowid').all();
  migrateCapturingLog(database, MATCH_MIGRATION.version);
  assert.deepEqual(database.prepare('SELECT * FROM recipe_ingredient_pantry_matches ORDER BY rowid').all(), before,
    'unread for one release, so the previous version still finds its matches (#1448); migration 331 drops it');

  database.prepare('DELETE FROM pantry_items WHERE id = 14').run();
  assert.equal(householdMatchesOf(database).zucker?.product_id, 4, 'the match names the product, which outlives its last batch');
  database.prepare('DELETE FROM pantry_products WHERE id = 4').run();
  assert.equal(householdMatchesOf(database).zucker, undefined, 'deleting the product deletes its match (CASCADE)');
  assert.ok(database.prepare('SELECT 1 FROM recipes WHERE id = 2').get(), 'the recipe stays');
});

test('migration 288 knows no "confirmed: not in stock" state: an ingredient without a match stays without one', () => {
  // v222 cleared a match by deleting its row; nothing else marked an
  // ingredient. Unknown, not missing.
  const database = databaseWithBatchMatches();
  database.prepare("INSERT INTO recipe_ingredients (recipe_id, name) VALUES (1, 'Hefe'), (1, 'Mehl')").run();
  migrateCapturingLog(database);
  assert.equal(householdMatchesOf(database).hefe, undefined);
  const columns = database.prepare('PRAGMA table_info(pantry_product_matches)').all().map((/** @type {any} */ c) => c.name);
  assert.deepEqual(columns, ['ingredient_key', 'product_id', 'confirmed_by', 'created_at', 'updated_at'],
    'one wording, one product; no state column');
  const fk = database.prepare('PRAGMA foreign_key_list(pantry_product_matches)').all();
  assert.deepEqual(fk.map((/** @type {any} */ f) => [f.from, f.table, f.on_delete]).sort(), [
    ['confirmed_by', 'users', 'SET NULL'],
    ['product_id', 'pantry_products', 'CASCADE'],
  ]);
  assert.throws(() => database.prepare("INSERT INTO pantry_product_matches (ingredient_key, product_id) VALUES ('', 1)").run(),
    /CHECK constraint failed/, 'an empty wording is no wording');
});

test('migration 288 is frozen: it imports nothing and carries its own copy of the key', () => {
  const source = MATCH_MIGRATION.afterUp.toString();
  for (const live of ['ingredientMatchKey', 'productKey', 'groupBatchesIntoProducts', 'assignPantryProduct']) {
    assert.ok(!source.includes(live), `the carry-over calls ${live} - a later change to it would change this migration`);
  }
  // The entry is TypeScript (server/migrations/): Node strips its types to blanks.
  assert.ok(source.replace(/ +/g, ' ').includes("const frozenKey = (name ) => String(name ?? '').trim().replace(/\\s+/g, ' ').toLowerCase() || null;"),
    'the key of v253, frozen');
  assert.doesNotMatch(MATCH_MIGRATION.up, /DROP TABLE/, 'the old table stays');
});

// --------------------------------------------------------------------------
// Migration 331: the old per-recipe table goes after its release (#1448)
// --------------------------------------------------------------------------

/** @type {any} */
const DROP_MIGRATION = dbmod.MIGRATIONS.find((m) => typeof m.up === 'string'
  && /DROP TABLE IF EXISTS recipe_ingredient_pantry_matches\b/.test(m.up));

/**
 * Everything the schema holds on one table: the table, its indexes, its triggers.
 * @param {any} database
 * @param {string} table
 */
const schemaOf = (database, table) => database.prepare(
  'SELECT type, name, sql FROM sqlite_master WHERE tbl_name = ? ORDER BY type, name',
).all(table);

test('migration 331 is found by what it does, exactly once, after 288, and drops only the old table', () => {
  assert.ok(DROP_MIGRATION, 'the migration that drops recipe_ingredient_pantry_matches');
  assert.equal(dbmod.MIGRATIONS.filter((m) => typeof m.up === 'string'
    && m.up.includes('recipe_ingredient_pantry_matches')).length, 2, 'v222 creates it, this one drops it');
  assert.ok(DROP_MIGRATION.version > MATCH_MIGRATION.version, 'after the carry-over of 288');
  assert.deepEqual(DROP_MIGRATION.up.match(/\b(DROP|DELETE|ALTER|UPDATE|INSERT)\b[^;]*/gi),
    ['DROP TABLE IF EXISTS recipe_ingredient_pantry_matches'], 'one statement, nothing else');
  assert.equal(DROP_MIGRATION.afterUp, undefined);
  assert.ok(!DROP_MIGRATION.foreignKeysOff, 'nothing references the table, so the drop runs with foreign keys on');
});

test('migration 331 drops the old table with its index and trigger; the household matches stay as 288 carried them', () => {
  const database = databaseWithBatchMatches();
  migrateCapturingLog(database, DROP_MIGRATION.version - 1);
  assert.deepEqual(schemaOf(database, 'recipe_ingredient_pantry_matches').map((/** @type {any} */ r) => r.name),
    ['idx_ripm_pantry_item', 'sqlite_autoindex_recipe_ingredient_pantry_matches_1', 'recipe_ingredient_pantry_matches', 'trg_ripm_updated_at'],
    'still there the release before, with the index of its primary key');
  const matches = householdMatchesOf(database);
  const schema = schemaOf(database, 'pantry_product_matches');
  const counts = () => database.prepare(`
    SELECT (SELECT COUNT(*) FROM recipes) AS recipes, (SELECT COUNT(*) FROM pantry_items) AS items,
           (SELECT COUNT(*) FROM pantry_products) AS products, (SELECT COUNT(*) FROM users) AS users
  `).get();
  const before = counts();

  migrateCapturingLog(database, DROP_MIGRATION.version);
  assert.deepEqual(schemaOf(database, 'recipe_ingredient_pantry_matches'), [], 'table, index and trigger are gone');
  assert.equal(Object.keys(matches).length, 4, 'the carry-over had something to keep');
  assert.deepEqual(householdMatchesOf(database), matches, 'every household match stays, row for row');
  assert.deepEqual(schemaOf(database, 'pantry_product_matches'), schema, 'its table, index and trigger are untouched');
  assert.deepEqual(counts(), before, 'the parents of the old rows stay');
  assert.deepEqual(database.prepare('PRAGMA foreign_key_check').all(), []);
});

test('migration 331: a database migrated from zero has no old table, and running the drop again changes nothing', () => {
  const database = databaseAt(Infinity);
  assert.deepEqual(schemaOf(database, 'recipe_ingredient_pantry_matches'), []);
  assert.ok(schemaOf(database, 'pantry_product_matches').length > 0);
  assert.doesNotThrow(() => database.exec(DROP_MIGRATION.up), 'IF EXISTS');
});

test('a move that empties a product takes its recipe matches along; one that leaves a batch does not', () => {
  const database = databaseAt(Infinity);
  const milk = database.prepare("INSERT INTO pantry_items (name, unit, created_by) VALUES ('Milch', 'l', 1)").run().lastInsertRowid;
  const from = assignPantryProduct(database, milk, { userId: 1 });
  database.prepare("INSERT INTO pantry_product_matches (ingredient_key, product_id) VALUES ('milch', ?), ('vollmilch', ?)").run(from, from);
  database.prepare("UPDATE pantry_items SET name = 'Vollmilch' WHERE id = ?").run(milk);
  const to = assignPantryProduct(database, milk, { userId: 1 });
  assert.notEqual(to, from);
  assert.deepEqual(database.prepare('SELECT DISTINCT product_id AS p FROM pantry_product_matches').all().map((/** @type {any} */ r) => r.p), [to],
    'the same single UPDATE a merge of two products needs');

  const second = database.prepare("INSERT INTO pantry_items (name, unit, created_by) VALUES ('Vollmilch', 'l', 1)").run().lastInsertRowid;
  assignPantryProduct(database, second, { userId: 1 });
  database.prepare("UPDATE pantry_items SET name = 'Hafermilch' WHERE id = ?").run(second);
  assignPantryProduct(database, second, { userId: 1 });
  assert.deepEqual(database.prepare('SELECT DISTINCT product_id AS p FROM pantry_product_matches').all().map((/** @type {any} */ r) => r.p), [to],
    'Vollmilch keeps a batch and its matches');
});
