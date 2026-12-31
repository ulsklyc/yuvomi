/**
 * Module: Household products above the stock batches (#1448, parts 1, 3, 4 and 5)
 * Purpose: Which product a pantry batch belongs to, for every path that writes a
 *          batch, and the live grouping that puts batches without a product into
 *          products at the start of the server (migration 253 has a frozen copy),
 *          the minimum a batch write hands to its product (step 3), the
 *          recipe matches a move hands along with the batch (step 4), and the
 *          product edited as a whole: renamed, merged, deleted with its
 *          batches (step 5).
 * Dependencies: public/shared/ingredient-match-key.ts (isomorphic)
 *
 * IDENTITY IS THE HOUSEHOLD'S OWN WORDING (docs/DECISIONS.md, 7). A batch joins
 * the product with the same name and the same unit; the name is compared trimmed,
 * with whitespace collapsed and case-insensitive, the normalisation of
 * `ingredientMatchKey()`. No similarity, no catalogue. The unit is compared as
 * stored: "Rice, kg" and "Rice, g" are two products (no unit conversion).
 *
 * A NAME WITH NOTHING LEFT AFTER NORMALISING has no key (`name_key` NULL). Such a
 * batch gets a product of its own and is never grouped with another one: two
 * unnamed rows are not known to be the same thing, and joining them would add up
 * stock that has nothing in common. The routes refuse an empty name, so only
 * rows from before that validation can be like this.
 *
 * A PRODUCT OUTLIVES ITS LAST BATCH. Moving or deleting a batch never deletes a
 * product; deleting a product is its own action (step 5). The
 * household's recipe matches (`pantry_product_matches`, step 4) name products,
 * so using up a batch leaves them standing.
 *
 * Every function takes the database handle and runs inside the caller's
 * transaction: the batch and its product are written together or not at all.
 */

import { ingredientMatchKey } from '../../public/shared/ingredient-match-key.ts';

/**
 * The key under which a product is found, or null for a name with nothing left.
 * The runtime rule: the writers and the adoption at start use it. Migration 253
 * carries its own frozen copy of key and grouping, see there.
 * @param {unknown} name
 * @returns {string|null}
 */
export function productKey(name) {
  return ingredientMatchKey(name) || null;
}

/**
 * Put a batch into the product its name and unit belong to, after the batch was
 * written. Call it from every path that writes a batch's name, unit or category.
 *
 * - The batch stays in its product while key and unit still match.
 * - Otherwise it joins the product with that key and unit, which is created when
 *   there is none. The product it leaves stays, with or without batches.
 * - A product CREATED by such a move takes over the minimum of the product the
 *   batch came from (#2118, point 2): the dialog sends the minimum only when it
 *   was changed, so a rename sends none, and before step 3 the minimum stayed
 *   with the batch through a rename. A product the batch JOINS keeps its own
 *   minimum. A write that names `min_quantity` sets it afterwards
 *   (writeMinimumThrough), in the same transaction.
 * - A move that leaves the product it came from WITHOUT BATCHES takes the
 *   minimum along (#2118, decided in review): that product keeps none, and a
 *   product the batch joins that has none takes it over (one with a minimum of
 *   its own keeps that). Otherwise a rename would leave an empty product that
 *   reads "Out of stock" and counts on the pantry tab until somebody deletes
 *   it; this way a rename leaves the count where it was. The empty product
 *   stays and can be deleted. A product that keeps other batches keeps its
 *   minimum: it still speaks for them.
 * - The same move takes the product's RECIPE MATCHES along (#1448, part 4), so
 *   renaming the only batch leaves the recipes where they pointed before.
 * - The product's NAME is set when it is created and does not follow a batch:
 *   renaming one batch moves it to another product (#1448, point 5), a case or
 *   whitespace change keeps it where it is, and renaming the product with all
 *   its batches is an action of its own (editPantryProduct, step 5).
 * - The product's CATEGORY follows the batch written last. The category belongs
 *   to the product; the batch dialog changes it as before, and since step 5
 *   the product can be edited on its own as well (editPantryProduct, which
 *   writes it to all batches). The same rule migration 253 applies to
 *   existing stock (the most recently updated batch of a group).
 *
 * @param {import('better-sqlite3-multiple-ciphers').Database} database
 * @param {number|bigint} itemId
 * `syncCategory` decides whether the batch's category is written to the product
 * when it stays in the same one: set it when the write changed the category (a
 * new batch, or an edit that set another category). A write that leaves the
 * category as it was (an edit of the expiry, say) does not push a stale batch
 * category onto the product. A batch that moves to another product always
 * brings its category along.
 *
 * @param {{ userId?: number|null, syncCategory?: boolean }} [options] who wrote,
 *   for a product created here; whether the category flows to the product
 * @returns {number|null} the product id, null when the batch does not exist
 */
export function assignPantryProduct(database, itemId, { userId = null, syncCategory = true } = {}) {
  const item = database.prepare(
    'SELECT id, name, unit, category, product_id FROM pantry_items WHERE id = ?'
  ).get(itemId);
  if (!item) return null;

  const key = productKey(item.name);
  let product = item.product_id == null
    ? null
    : database.prepare('SELECT id, name, name_key, unit, category, min_quantity FROM pantry_products WHERE id = ?').get(item.product_id);
  const from = product;

  if (!product || product.unit !== item.unit || product.name_key !== key) {
    product = key === null
      ? null
      : database.prepare(
        'SELECT id, name, name_key, unit, category FROM pantry_products WHERE name_key = ? AND unit = ?'
      ).get(key, item.unit);
    if (!product) {
      const created = database.prepare(`
        INSERT INTO pantry_products (name, name_key, unit, category, min_quantity, created_by)
        VALUES (?, ?, ?, ?, ?, (SELECT id FROM users WHERE id = ?))
      `).run(item.name, key, item.unit, item.category, from?.min_quantity ?? null, userId);
      product = { id: Number(created.lastInsertRowid), name: item.name, category: item.category };
    }
  }

  const moved = item.product_id !== product.id;
  if ((syncCategory || moved) && product.category !== item.category) {
    database.prepare('UPDATE pantry_products SET category = ? WHERE id = ?').run(item.category, product.id);
  }
  if (moved) {
    database.prepare('UPDATE pantry_items SET product_id = ? WHERE id = ?').run(product.id, item.id);
    if (from) handOverFromEmptiedProduct(database, from, product.id);
  }
  return product.id;
}

/**
 * What a product a move has just left hands to the product the batch moved to,
 * when no batch is left in it. Runs in the caller's transaction, right after
 * the move; a product that keeps other batches keeps everything, since it
 * still speaks for them.
 *
 * - THE MINIMUM goes along, unless the target has a minimum of its own, and the
 *   product left behind keeps none (#2118).
 * - THE RECIPE MATCHES go along (#1448, part 4): a wording that named the
 *   product now names the one its last batch moved to. Before part 4 a match
 *   named the batch and followed it through a rename; without this, renaming
 *   the only "Milch" to "Vollmilch" would leave the recipe pointing at an empty
 *   product. It is the one UPDATE a merge of two products needs as well.
 *
 * @param {import('better-sqlite3-multiple-ciphers').Database} database
 * @param {{ id: number, min_quantity: number|null }} from the product as it was before the move
 * @param {number} toId the product the batch moved to
 */
function handOverFromEmptiedProduct(database, from, toId) {
  if (database.prepare('SELECT 1 FROM pantry_items WHERE product_id = ? LIMIT 1').get(from.id)) return;
  database.prepare('UPDATE pantry_product_matches SET product_id = ? WHERE product_id = ?').run(toId, from.id);
  if (from.min_quantity == null) return;
  database.prepare('UPDATE pantry_products SET min_quantity = ? WHERE id = ? AND min_quantity IS NULL')
    .run(from.min_quantity, toId);
  database.prepare('UPDATE pantry_products SET min_quantity = NULL WHERE id = ?').run(from.id);
}

/**
 * Put every batch without a matching product into one: a batch with no product,
 * and a batch whose name key or unit no longer matches its product's (renamed by
 * an older version, which does not know products). Grouped by key and unit,
 * joining an existing product with that key and unit, otherwise creating one;
 * a product left without batches stays. THE LIVE GROUPING, used by the start of
 * the server (with the runtime key) for batches an older version wrote or
 * renamed. A batch that matches its product is not touched, so a second run
 * finds nothing.
 *
 * A new product takes name and category from the most recently updated batch of
 * its group (the household's latest wording), `created_by` and `created_at` from
 * the oldest batch (the product existed since then), and the highest minimum
 * its batches carry: an older version still writes the minimum on the batch,
 * and the highest warns early rather than late (the rule of migration 276).
 * An existing product is joined as it is, its minimum included.
 *
 * MIGRATION 253 DOES NOT CALL THIS FUNCTION. It carries its own frozen copy of
 * key and grouping (see the entry in server/db.js), so this function may change
 * with later steps (the minimum, say) without changing what the migration does.
 * test:pantry-products asserts that both give the same products today; when a
 * change here turns that test red on purpose, adjust the test, not the
 * migration.
 *
 * Batches keep their `updated_at`: the triggers of pantry_items rest while
 * `product_id` is set and are put back with their stored text, in the caller's
 * transaction. Grouping is not an edit by anybody.
 *
 * @param {import('better-sqlite3-multiple-ciphers').Database} database
 * @param {(name: unknown) => string} keyOf the normalisation; '' means no key
 * @returns {{ batches: number, created: number }}
 */
export function groupBatchesIntoProducts(database, keyOf) {
  // One query over batch and product; the key is compared in JS, because it is
  // built there (SQLite's lower() folds ASCII only).
  const orphans = database.prepare(`
    SELECT pi.id, pi.name, pi.unit, pi.category, pi.created_by, pi.created_at, pi.updated_at,
           pi.min_quantity,
           pp.id AS product, pp.name_key AS product_key, pp.unit AS product_unit
    FROM pantry_items pi LEFT JOIN pantry_products pp ON pp.id = pi.product_id
    ORDER BY pi.id
  `).all().filter((row) => row.product === null
    || row.product_unit !== row.unit
    || row.product_key !== (keyOf(row.name) || null));
  if (orphans.length === 0) return { batches: 0, created: 0 };

  const groups = new Map();
  for (const row of orphans) {
    const key = keyOf(row.name) || null;
    // A batch without a key is a group of its own (see the module comment).
    const groupId = key === null ? `#${row.id}` : `${row.unit}\u0000${key}`;
    if (!groups.has(groupId)) groups.set(groupId, { key, unit: row.unit, rows: [] });
    groups.get(groupId).rows.push(row);
  }

  const findProduct = database.prepare('SELECT id FROM pantry_products WHERE name_key = ? AND unit = ?');
  const insertProduct = database.prepare(`
    INSERT INTO pantry_products (name, name_key, unit, category, min_quantity, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, (SELECT id FROM users WHERE id = ?), ?, ?)
  `);
  const setProduct = database.prepare('UPDATE pantry_items SET product_id = ? WHERE id = ?');

  const triggers = database.prepare(`
    SELECT name, sql FROM sqlite_master
    WHERE type = 'trigger' AND tbl_name = 'pantry_items' AND sql IS NOT NULL
    ORDER BY rowid
  `).all();
  for (const trigger of triggers) database.exec(`DROP TRIGGER "${trigger.name}"`);

  let created = 0;
  for (const group of groups.values()) {
    let productId = group.key === null ? null : findProduct.get(group.key, group.unit)?.id ?? null;
    if (productId === null) {
      const latest = group.rows.reduce((a, b) => (
        b.updated_at > a.updated_at || (b.updated_at === a.updated_at && b.id > a.id) ? b : a
      ));
      const oldest = group.rows.reduce((a, b) => (
        b.created_at < a.created_at || (b.created_at === a.created_at && b.id < a.id) ? b : a
      ));
      productId = Number(insertProduct.run(
        latest.name, group.key, group.unit, latest.category, highestMinimum(group.rows),
        oldest.created_by, oldest.created_at, latest.updated_at
      ).lastInsertRowid);
      created += 1;
    }
    for (const row of group.rows) setProduct.run(productId, row.id);
  }

  for (const trigger of triggers) database.exec(trigger.sql);
  return { batches: orphans.length, created };
}

/**
 * The highest minimum among batches, or null when none carries one (#1448,
 * point 1: the highest warns early rather than late).
 * @param {Array<{ min_quantity: number|null }>} rows
 * @returns {number|null}
 */
function highestMinimum(rows) {
  const mins = rows.map((row) => row.min_quantity).filter((value) => value != null);
  return mins.length ? Math.max(...mins) : null;
}

/**
 * Write a minimum given on a batch through to the batch's product (#1448,
 * step 3).
 *
 * THE MINIMUM BELONGS TO THE PRODUCT: low and out are read over the sum of its
 * batches. `/api/v1` still accepts `min_quantity` on a batch for the
 * deprecation window and writes it here, so a client that worked yesterday
 * keeps working. Call it after assignPantryProduct(), so a renamed batch sets
 * the minimum of the product it now belongs to.
 *
 * @param {import('better-sqlite3-multiple-ciphers').Database} database
 * @param {number|bigint} itemId
 * @param {number|null} minQuantity the new minimum, null clears it
 * @returns {boolean} whether the product's minimum changed
 */
export function writeMinimumThrough(database, itemId, minQuantity) {
  const row = database.prepare(`
    SELECT pp.id, pp.min_quantity FROM pantry_items pi
    JOIN pantry_products pp ON pp.id = pi.product_id
    WHERE pi.id = ?
  `).get(itemId);
  const next = minQuantity ?? null;
  if (!row || row.min_quantity === next) return false;
  database.prepare('UPDATE pantry_products SET min_quantity = ? WHERE id = ?').run(next, row.id);
  return true;
}

// --------------------------------------------------------
// Editing a product as a whole (#1448, step 5)
// --------------------------------------------------------

/**
 * The connection the functions below run on: better-sqlite3 in production,
 * node:sqlite in tests; rows come back untyped.
 * @typedef {{ prepare(sql: string): any, exec(sql: string): unknown }} SqlDatabase
 */

/**
 * Delete one batch the way DELETE /pantry/:itemId does: the row and its
 * expiry reminder. `reminders` has no foreign key on its entity (entity_id is
 * polymorphic over several tables), so whoever deletes a batch clears its
 * reminder; this is the one place that does both: for the batch route, for
 * the undo of an import from Shopping, and for a product deleted with its
 * batches (#1448, the review note on #2023: the ON DELETE CASCADE of
 * `pantry_items.product_id` would skip it).
 *
 * @param {SqlDatabase} database
 * @param {number|bigint} itemId
 * @returns {boolean} whether there was such a batch
 */
export function deletePantryBatch(database, itemId) {
  const result = database.prepare('DELETE FROM pantry_items WHERE id = ?').run(itemId);
  if (result.changes === 0) return false;
  database.prepare("DELETE FROM reminders WHERE entity_type = 'pantry_item' AND entity_id = ?").run(itemId);
  return true;
}

/**
 * A product with its numbers, as `products` of GET /pantry lists it.
 * @param {SqlDatabase} database
 * @param {number} productId
 */
export function loadPantryProduct(database, productId) {
  return database.prepare(`
    SELECT p.id, p.name, p.unit, p.category, p.min_quantity,
           COUNT(pi.id) AS batch_count, ROUND(COALESCE(SUM(pi.quantity), 0), 2) AS total_quantity,
           (SELECT COUNT(*) FROM pantry_product_matches m WHERE m.product_id = p.id) AS match_count
    FROM pantry_products p
    LEFT JOIN pantry_items pi ON pi.product_id = p.id
    WHERE p.id = ?
    GROUP BY p.id
  `).get(productId);
}

/**
 * Change a product's name, unit, category or minimum once for all its batches
 * (#1448, step 5). Runs in the caller's transaction.
 *
 * - THE BATCHES FOLLOW WHAT CHANGED. A field the request sends and that
 *   differs from the product's is written to every batch (the batch name is
 *   the product's mirror, read by reminders, search and the handovers); a
 *   field it does not change is left on the batches as they hold it, so a
 *   minimum or a rename never moves a batch filed in a category of its own.
 *   A category change does put every batch into the new category. Each batch
 *   whose fields change gets `version + 1` like every write to a batch
 *   (#3388). The quantities stay as they are: a unit change relabels, it does
 *   not convert, as a unit change in the batch dialog always did.
 * - A NAME AND UNIT THAT BELONG TO ANOTHER PRODUCT are refused (`exists`,
 *   with that product): that would be a merge, and a merge is asked for on
 *   its own (mergePantryProducts), never done in passing.
 * - The minimum, when `min_quantity` is given; null clears it.
 *
 * @param {SqlDatabase} database
 * @param {number} productId
 * @param {{ name?: string, unit?: string, category?: string, min_quantity?: number|null }} changes
 *   validated values; a key left out keeps the product's
 * @returns {{ status: 'not_found' } | { status: 'exists', other: { id: number, name: string, unit: string } }
 *   | { status: 'ok', batches: number }} `batches`: how many batches changed
 */
export function editPantryProduct(database, productId, changes) {
  const product = database.prepare('SELECT id, name, name_key, unit, category, min_quantity FROM pantry_products WHERE id = ?').get(productId);
  if (!product) return { status: 'not_found' };

  const name = changes.name ?? product.name;
  const unit = changes.unit ?? product.unit;
  const category = changes.category ?? product.category;
  const minimum = 'min_quantity' in changes ? (changes.min_quantity ?? null) : product.min_quantity;
  const renamed = name !== product.name;
  const unitChanged = unit !== product.unit;
  const recategorised = category !== product.category;
  // A product without a key (a name with nothing left, from before the routes
  // refused one) keeps it until it gets a real name.
  const key = renamed ? productKey(name) : product.name_key;

  if (key !== null && (renamed || unitChanged)) {
    const other = database.prepare(
      'SELECT id, name, unit FROM pantry_products WHERE name_key = ? AND unit = ? AND id != ?'
    ).get(key, unit, product.id);
    if (other) return { status: 'exists', other };
  }

  database.prepare(`
    UPDATE pantry_products SET name = ?, name_key = ?, unit = ?, category = ?, min_quantity = ? WHERE id = ?
  `).run(name, key, unit, category, minimum, product.id);

  // Only a field that changed reaches the batches, and only a batch that
  // differs in it is written: a batch spelled "milch" under "Milch" keeps its
  // spelling while only the unit changes, and one in a category of its own
  // keeps it while only the name or the minimum changes.
  const on = (/** @type {boolean} */ flag) => (flag ? 1 : 0);
  const { changes: batches } = database.prepare(`
    UPDATE pantry_items
    SET name = CASE WHEN ? THEN ? ELSE name END,
        unit = CASE WHEN ? THEN ? ELSE unit END,
        category = CASE WHEN ? THEN ? ELSE category END,
        version = version + 1
    WHERE product_id = ?
      AND ((? AND name IS NOT ?) OR (? AND unit IS NOT ?) OR (? AND category IS NOT ?))
  `).run(on(renamed), name, on(unitChanged), unit, on(recategorised), category, product.id,
    on(renamed), name, on(unitChanged), unit, on(recategorised), category);
  return { status: 'ok', batches };
}

/**
 * Merge one product into another (#1448, step 5): "Milch" and "Vollmilch"
 * are the same thing in this household. Runs in the caller's transaction.
 *
 * - THE BATCHES MOVE to the target and take its name and category (the batch
 *   name mirrors its product, and the start-up grouping would move a batch
 *   whose name no longer matches its product back out). Their quantities,
 *   places and dates stay; two batches are never added into one. Each one
 *   gets `version + 1` (#3388).
 * - THE RECIPE MATCHES MOVE with one statement (#1448, part 4): a wording that
 *   named the source now names the target.
 * - THE MINIMUM: the target keeps its own and takes the source's only when it
 *   has none, the rule of a move that empties a product (#2118).
 * - THE UNITS MUST BE THE SAME (`unit_mismatch`): adding 500 g to a product
 *   kept in pcs makes no total, and converting g into kg would round amounts
 *   below 0.01 away. The unit of one product can be changed first.
 * - The source is deleted; it has no batches and no matches left.
 *
 * @param {SqlDatabase} database
 * @param {number} sourceId the product that goes
 * @param {number} targetId the product that stays
 * @returns {{ status: 'not_found' } | { status: 'same' } | { status: 'unit_mismatch' }
 *   | { status: 'ok', batches: number, matches: number }}
 */
export function mergePantryProducts(database, sourceId, targetId) {
  if (sourceId === targetId) return { status: 'same' };
  const find = database.prepare('SELECT id, name, unit, category, min_quantity FROM pantry_products WHERE id = ?');
  const source = find.get(sourceId);
  const target = find.get(targetId);
  if (!source || !target) return { status: 'not_found' };
  if (source.unit !== target.unit) return { status: 'unit_mismatch' };

  const { changes: batches } = database.prepare(`
    UPDATE pantry_items SET product_id = ?, name = ?, unit = ?, category = ?, version = version + 1
    WHERE product_id = ?
  `).run(target.id, target.name, target.unit, target.category, source.id);
  const { changes: matches } = database.prepare('UPDATE pantry_product_matches SET product_id = ? WHERE product_id = ?')
    .run(target.id, source.id);
  if (target.min_quantity == null && source.min_quantity != null) {
    database.prepare('UPDATE pantry_products SET min_quantity = ? WHERE id = ?').run(source.min_quantity, target.id);
  }
  database.prepare('DELETE FROM pantry_products WHERE id = ?').run(source.id);
  return { status: 'ok', batches, matches };
}

/**
 * Delete a product with all its batches (#1448, step 5). Every batch goes
 * through deletePantryBatch(), so its reminder goes with it; then the product,
 * whose recipe matches follow by ON DELETE CASCADE. Runs in the caller's
 * transaction.
 *
 * @param {SqlDatabase} database
 * @param {number} productId
 * @returns {number} how many batches were deleted
 */
export function deletePantryProductWithBatches(database, productId) {
  const ids = database.prepare('SELECT id FROM pantry_items WHERE product_id = ? ORDER BY id').all(productId);
  for (const { id } of ids) deletePantryBatch(database, id);
  database.prepare('DELETE FROM pantry_products WHERE id = ?').run(productId);
  return ids.length;
}
