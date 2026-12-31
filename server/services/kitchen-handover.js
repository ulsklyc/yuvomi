/**
 * Module: Kitchen handover to a shopping list (R23, D2)
 * Purpose: The ONE rule for what a kitchen path puts on a shopping list - recipe,
 *          meal card, meal-plan import (week and date range) and pantry. Plus the
 *          meal-plan source those paths share: which ingredients a range of meals
 *          has, including meals planned from a recipe.
 * Dependencies: public/shared/ingredient-match-key.ts (isomorphic),
 *               server/services/shopping-import.js (aggregation),
 *               server/services/caldav-todo-outbound.js (mirrored lists)
 *
 * WHY ONE FUNCTION. Until R23 there were three rules at four handovers: the recipe
 * skipped open items of the same name, the pantry did the same with SQLite's
 * NOCASE (ASCII only - "Öl" and "öl" were two items), and the meal card and both
 * meal-plan imports wrote everything again. Planning Monday's and Tuesday's dish
 * from the same recipe put "Zwiebeln" on the list twice; importing the week after
 * tapping a card did it again (Critique R23, G3 P1). The rule now lives here:
 *
 *   An OPEN (unchecked) item on the target list with the same normalised name
 *   means the row is skipped and counted. A checked item does not count - it was
 *   bought, and the next dish needs it again.
 *
 *   A MEAL REOPENS THAT CHECKED ITEM instead of writing a second one (#3968):
 *   it is unchecked, takes the meal's amount (and keeps its own when the meal
 *   names none - what was bought is not added to what is needed), and keeps
 *   everything else. Its recorded price stays in the purchase history. Recipes
 *   and the pantry write a new item.
 *
 *   A MEAL ADDS ITS AMOUNT to that open item instead (#2877): bacon for Monday and
 *   for Thursday is one item with both amounts. Only the meal paths ask for it
 *   (`addAmounts`): their ingredients carry `on_shopping_list`, so nothing is added
 *   twice. A recipe is a template without such a mark, and the pantry asks for its
 *   shortfall, which an open item already covers - both keep skipping.
 *
 * The name is normalised like every other kitchen identity (ingredientMatchKey:
 * trimmed, inner whitespace collapsed, toLowerCase - which, unlike SQLite's
 * lower(), knows "Ö"). No stemming, no synonyms: "Zwiebel" and "Zwiebeln" stay two
 * names (docs/DECISIONS.md, 7 - a guessed identity is a catalogue).
 *
 * TWO ROWS OF ONE NAME IN ONE BATCH are not a duplicate, they are one item: they
 * merge into one row, and their quantities are joined ("2 + 1 Stück") when the
 * aggregation could not add them up. Skipping the second one would lose its
 * amount and count it as "already on the list", which it was not.
 *
 * Every function takes the database handle and runs synchronously; the callers
 * wrap them in their transaction (no await anywhere near this).
 */

import { ingredientMatchKey } from '../../public/shared/ingredient-match-key.ts';
import { aggregateMealIngredients } from './shopping-import.js';
import { markTodoOutbound } from './caldav-todo-outbound.js';
import { MAX_QUANTITY_PART, MAX_SHOPPING_ITEMS } from '../openapi/array-limits.js';
import { MAX_SHORT } from '../api/formats.ts';

/**
 * THE UNDO HAS TO FIT (#2810, follow-up 5b). Every handover answers `added_ids`
 * (and the meal paths `ingredient_ids`), and the client sends them back
 * unchanged, in ONE request, to `POST /shopping/items/undo-transfer` - one
 * request so the undo stays atomic. That operation takes at most
 * MAX_SHOPPING_ITEMS ids per list. A handover that could answer more is
 * therefore refused before it writes anything: `added_ids` is at most the
 * number of rows, `ingredient_ids` at most the number of source ingredients,
 * and the rows come from the ingredients, so the source count bounds both.
 */
export const MAX_HANDOVER_INGREDIENTS = MAX_SHOPPING_ITEMS;

/** @param {number} count source ingredients of one handover */
export const handoverTooLarge = (count) => count > MAX_HANDOVER_INGREDIENTS;

/** The 400 of a handover whose undo would not fit (`kitchen_transfer_too_large`). */
export const handoverTooLargeAnswer = () => ({
  error: `A transfer takes at most ${MAX_HANDOVER_INGREDIENTS} ingredients at a time.`,
  code: 400,
  reason: 'kitchen_transfer_too_large',
  params: { limit: MAX_HANDOVER_INGREDIENTS },
});

/** The key a shopping item is compared under; '' when nothing is left. */
export const shoppingNameKey = (name) => ingredientMatchKey(name);

/**
 * How many names were left out as usually at home (#3792): by name, like `added`
 * and `skipped`, so salt in five meals counts once.
 * @param {Array<{ name: string }>} whole
 * @param {Array<{ name: string }>} kept
 */
export function namesLeftOut(whole, kept) {
  const names = (/** @type {Array<{ name: string }>} */ entries) => new Set(entries.map((entry) => shoppingNameKey(entry.name))).size;
  return names(whole) - names(kept);
}

/**
 * Household-wide ingredient keys marked as usually at home (#3792).
 * @param {ReturnType<typeof import('../db.js').get>} database
 * @returns {Set<string>}
 */
export function usualIngredientKeys(database) {
  const rows = database.prepare('SELECT ingredient_key FROM shopping_usual_ingredients').all();
  return new Set(rows.map((row) => row.ingredient_key));
}

/**
 * Rows of one batch with the same name become one row.
 * @param {Array<{name: string, quantity?: string|null, category?: string, added_from_meal?: number|null, ingredientIds?: number[]}>} rows
 */
export function mergeSameName(rows = []) {
  const merged = new Map();
  for (const row of rows) {
    const key = shoppingNameKey(row?.name);
    if (!key) continue;
    const quantity = String(row.quantity ?? '').trim() || null;
    const ingredientIds = Array.isArray(row.ingredientIds) ? row.ingredientIds : [];
    const known = merged.get(key);
    if (!known) {
      merged.set(key, {
        name: String(row.name).trim(),
        quantity,
        category: row.category || 'Sonstiges',
        added_from_meal: row.added_from_meal ?? null,
        ingredientIds: [...ingredientIds],
        quantities: new Set(quantity ? [quantity] : []),
      });
      continue;
    }
    if (quantity) known.quantities.add(quantity);
    if (known.added_from_meal !== (row.added_from_meal ?? null)) known.added_from_meal = null;
    known.ingredientIds.push(...ingredientIds);
  }
  return [...merged.values()].map(({ quantities, ...row }) => ({ ...row, quantity: [...quantities].join(' + ') || null }));
}

/**
 * The open items of a list by key; of two with one name the older one.
 * @param {ReturnType<typeof import('../db.js').get>} database
 * @param {number} listId
 * @returns {Map<string, {id: number, name: string, quantity: string|null}>}
 */
function openItems(database, listId) {
  const rows = database.prepare('SELECT id, name, quantity FROM shopping_items WHERE list_id = ? AND is_checked = 0 ORDER BY id').all(listId);
  const items = new Map();
  for (const row of rows) {
    const key = shoppingNameKey(row.name);
    if (key && !items.has(key)) items.set(key, row);
  }
  return items;
}

/**
 * What the shopping lists say about meal ingredients (#3968), by name like every
 * handover: 'open' while an unchecked item of that name is on any list; 'bought'
 * when the ingredient was sent to a list and only checked ones are left. An
 * ingredient the lists say nothing about gets no `shopping_state`.
 *
 * The caller decides who may see this (read access to `shopping`).
 * @param {ReturnType<typeof import('../db.js').get>} database
 * @param {Array<{name: string, on_shopping_list?: number, shopping_state?: 'open'|'bought'}>} ingredients
 */
export function addShoppingStates(database, ingredients) {
  const open = new Set();
  const checked = new Set();
  for (const item of database.prepare('SELECT name, is_checked FROM shopping_items').all()) {
    (item.is_checked ? checked : open).add(shoppingNameKey(item.name));
  }
  for (const ingredient of ingredients) {
    const key = shoppingNameKey(ingredient.name);
    if (open.has(key)) ingredient.shopping_state = 'open';
    else if (ingredient.on_shopping_list && checked.has(key)) ingredient.shopping_state = 'bought';
  }
}

/**
 * The checked items of a list by key; of several with one name the newest one.
 * @param {ReturnType<typeof import('../db.js').get>} database
 * @param {number} listId
 * @returns {Map<string, number>}
 */
function checkedItems(database, listId) {
  const rows = database.prepare('SELECT id, name FROM shopping_items WHERE list_id = ? AND is_checked = 1 ORDER BY id').all(listId);
  return new Map(rows.map((row) => [shoppingNameKey(row.name), Number(row.id)]));
}

/**
 * Uncheck a bought item for a meal that needs it again. The purchase recorded
 * for it (#1003) is detached first, so ticking the item again records a second
 * purchase instead of overwriting the first.
 * @param {ReturnType<typeof import('../db.js').get>} database
 * @param {number} id
 * @param {string|null} incoming the meal's amount
 */
function reopenItem(database, id, incoming) {
  const read = database.prepare('SELECT * FROM shopping_items WHERE id = ?');
  const item = read.get(id);
  const after = incoming ?? item.quantity ?? null;
  database.prepare('UPDATE shopping_items SET is_checked = 0, quantity = ? WHERE id = ?').run(after, id);
  const purchase = database.prepare('SELECT id FROM shopping_purchases WHERE shopping_item_id = ?').get(id);
  if (purchase) {
    database.prepare('UPDATE shopping_purchases SET shopping_item_id = NULL WHERE id = ?').run(purchase.id);
    database.prepare('UPDATE shopping_items SET price_cents = NULL WHERE id = ?').run(id);
  }
  markTodoOutbound('shopping', item, read.get(id));
  return { id, before: item.quantity ?? null, after, ...(purchase ? { purchase_id: Number(purchase.id) } : {}) };
}

/**
 * The undo of `reopenItem()`: only while the item is still unchecked and shows
 * the amount the transfer wrote. What someone did since stays.
 * @param {ReturnType<typeof import('../db.js').get>} database
 * @param {{ id: number, before?: string|null, after?: string|null, purchase_id?: number }} entry
 * @returns {boolean} true when the item was checked off again
 */
export function closeReopenedItem(database, { id, before = null, after = null, purchase_id: purchaseId }) {
  const read = database.prepare('SELECT * FROM shopping_items WHERE id = ?');
  const item = read.get(id);
  const closed = database.prepare('UPDATE shopping_items SET is_checked = 1, quantity = ? WHERE id = ? AND is_checked = 0 AND quantity IS ?')
    .run(before, id, after).changes;
  if (!closed) return false;
  if (purchaseId) {
    const attached = database.prepare('UPDATE shopping_purchases SET shopping_item_id = ? WHERE id = ? AND shopping_item_id IS NULL AND item_name = ?')
      .run(id, purchaseId, item.name.trim()).changes;
    if (attached) {
      database.prepare('UPDATE shopping_items SET price_cents = (SELECT price_cents FROM shopping_purchases WHERE id = ?) WHERE id = ?')
        .run(purchaseId, id);
    }
  }
  markTodoOutbound('shopping', item, read.get(id));
  return true;
}

/**
 * The amount of an open item with a meal's amount added, by the rules of one
 * transfer: what has the same unit is summed, the rest is joined ("2 + 1 Stück").
 * A joined amount is taken apart first, so a third meal still finds its unit.
 * Null: nothing to add, the text would not fit into the field any more, or it
 * has more or longer parts than a transfer can leave: an undo sends the text back
 * (#3814), and taking it apart must not hold the server up.
 * @param {string|null|undefined} present
 * @param {string|null|undefined} incoming
 * @returns {string|null}
 */
function addedQuantity(present, incoming) {
  const parts = (/** @type {string|null|undefined} */ value) => String(value ?? '').split(' + ').map((part) => part.trim()).filter(Boolean);
  if (!parts(incoming).length) return null;
  const known = parts(present);
  if (known.length > MAX_SHOPPING_ITEMS || known.some((part) => part.length > MAX_QUANTITY_PART)) return null;
  const summed = aggregateMealIngredients([...known, ...parts(incoming)].map((quantity) => ({ name: '-', quantity })));
  const { quantity } = mergeSameName(summed)[0];
  return quantity && quantity.length <= MAX_SHORT ? quantity : null;
}

/**
 * What a handover WOULD do, without writing: for the preview of the meal-plan
 * import ("5 new, 2 already on the list"). A meal-plan path, so amounts are added.
 * @returns {{ added: number, updated: number, skipped: number }}
 */
export function previewHandover(database, listId, rows) {
  const items = previewItems(database, listId, rows);
  const count = (/** @type {string} */ outcome) => items.filter((item) => item.outcome === outcome).length;
  return { added: count('added'), updated: count('updated'), skipped: count('skipped') };
}

/**
 * The same answer per name, for the choice in the import dialog (#3792).
 * @param {ReturnType<typeof import('../db.js').get>} database
 * @param {number} listId
 * @param {Array<{name: string, quantity?: string|null, category?: string}>} rows
 * @param {Set<string>} [usualKeys]
 * @returns {{ name: string, quantity: string|null, outcome: 'added'|'updated'|'skipped', usual?: true }[]}
 */
export function previewItems(database, listId, rows, usualKeys = new Set()) {
  const present = openItems(database, listId);
  return mergeSameName(rows).map((row) => {
    const key = shoppingNameKey(row.name);
    const item = present.get(key);
    const raised = item && addedQuantity(item.quantity, row.quantity);
    return {
      name: row.name,
      quantity: row.quantity,
      outcome: !item ? 'added' : raised ? 'updated' : 'skipped',
      ...(usualKeys.has(key) ? { usual: true } : {}),
    };
  });
}

/**
 * A source without the ingredients somebody left out or marked as usually at home
 * (#3792), compared like every kitchen name. Explicit `names` (exclude) always win;
 * `include` overrides `usual` for this one transfer. Excluded ingredients stay
 * unmarked in the plan and are offered again next time.
 * @param {ReturnType<typeof mealPlanSource>} source
 * @param {string[]} [names]
 * @param {{ usual?: Set<string>, include?: string[] }} [options]
 */
export function leaveOut(source, names = [], { usual = new Set(), include = [] } = {}) {
  const out = new Set(names.map(shoppingNameKey));
  if (!out.size && !usual.size) return source;
  const included = new Set(include.map(shoppingNameKey));
  const kept = (/** @type {{ name: string }} */ entry) => {
    const key = shoppingNameKey(entry.name);
    if (out.has(key)) return false;
    if (usual.has(key) && !included.has(key)) return false;
    return true;
  };
  const ingredients = source.ingredients.filter(kept);
  return {
    ingredients,
    rows: source.rows.filter(kept),
    meals: new Set(ingredients.map((ingredient) => ingredient.meal_id)).size,
  };
}

/**
 * Put rows on a shopping list under the one rule above.
 *
 * Meal ingredients (`ingredientIds`) are marked `on_shopping_list = 1` when their
 * row was added, updated AND when it was skipped: the ingredient is on the list
 * either way, and the card stops offering a transfer it would only answer with
 * "already there". `ingredient_ids` names every ingredient this call marked, so
 * the undo can unmark exactly these (POST /shopping/items/undo-transfer) - until
 * R23 it guessed them back from meal id and name, which missed every row the
 * meal-plan import had summed over two meals.
 *
 * `updated_items` names each raised item with its amount before and after, and
 * `reopened_items` (left out when there is none) each item taken back from the
 * checked ones, for the same undo.
 *
 * @returns {{ added_ids: number[], reopened_items?: {id: number, before: string|null, after: string|null, purchase_id?: number}[], updated: number, updated_items: {id: number, before: string|null, after: string}[], skipped: number, ingredient_ids: number[] }}
 */
export function handOverToShoppingList(database, listId, rows, { addAmounts = false } = {}) {
  const present = openItems(database, listId);
  const bought = addAmounts ? checkedItems(database, listId) : new Map();
  const insert = database.prepare(`
    INSERT INTO shopping_items (list_id, name, quantity, category, added_from_meal)
    VALUES (?, ?, ?, ?, ?)
  `);
  const raise = database.prepare('UPDATE shopping_items SET quantity = ? WHERE id = ?');
  const mark = database.prepare('UPDATE meal_ingredients SET on_shopping_list = 1 WHERE id = ? AND on_shopping_list = 0');

  const addedIds = [];
  const reopenedItems = [];
  const updatedItems = [];
  const ingredientIds = [];
  let skipped = 0;
  for (const row of mergeSameName(rows)) {
    // One batch has each name once (mergeSameName), so `present` needs no update.
    const key = shoppingNameKey(row.name);
    const item = present.get(key);
    const after = item && addAmounts ? addedQuantity(item.quantity, row.quantity) : null;
    if (!item && bought.has(key)) {
      reopenedItems.push(reopenItem(database, bought.get(key), row.quantity));
    } else if (!item) {
      const info = insert.run(listId, row.name, row.quantity, row.category || 'Sonstiges', row.added_from_meal ?? null);
      addedIds.push(Number(info.lastInsertRowid));
    } else if (after) {
      raise.run(after, item.id);
      updatedItems.push({ id: Number(item.id), before: item.quantity ?? null, after });
    } else {
      skipped += 1;
    }
    for (const id of row.ingredientIds) {
      if (mark.run(id).changes) ingredientIds.push(Number(id));
    }
  }
  return { added_ids: addedIds, ...(reopenedItems.length ? { reopened_items: reopenedItems } : {}), updated: updatedItems.length, updated_items: updatedItems, skipped, ingredient_ids: ingredientIds };
}

/**
 * A meal planned from a recipe has no ingredients of its own, only its recipe_id.
 * On the first transfer its recipe's ingredients become real meal_ingredients, so
 * that the `on_shopping_list` flag can protect the MEAL from a second transfer
 * (the recipe is a template and gets no flag). The condition is "no ingredients at
 * all", not "none open": after a full transfer nothing is copied again.
 *
 * Until R23 only the meal card did this; the week import and the shopping list's
 * "From the meal plan" read meal_ingredients alone and missed every meal planned
 * from a recipe (Critique R23, G3: 5 of 8 meals, 27 ingredients missing).
 */
export function materializeRecipeIngredients(database, mealIds) {
  const meals = database.prepare(`
    SELECT m.id, m.recipe_id FROM meals m
    WHERE m.id = ? AND m.recipe_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM meal_ingredients mi WHERE mi.meal_id = m.id)
  `);
  const recipeIngredients = database.prepare(
    'SELECT name, quantity, category FROM recipe_ingredients WHERE recipe_id = ? ORDER BY id ASC',
  );
  const copy = database.prepare(
    'INSERT INTO meal_ingredients (meal_id, name, quantity, category, position) VALUES (?, ?, ?, ?, ?)',
  );
  for (const mealId of mealIds) {
    const meal = meals.get(mealId);
    if (!meal) continue;
    recipeIngredients.all(meal.recipe_id).forEach((/** @type {any} */ ing, /** @type {number} */ position) => {
      copy.run(meal.id, ing.name, ing.quantity, ing.category || 'Sonstiges', position);
    });
  }
}

/**
 * The open ingredients of the meals in a date range, aggregated for the list.
 *
 * `materialize: false` is the preview: recipe meals are read from their recipe
 * instead of being copied, so a preview writes nothing and still counts them.
 *
 * @returns {{ ingredients: { name: string, meal_id: number }[], rows: { name: string }[], meals: number }}
 *   `ingredients` the open source rows, `rows` what goes onto the list,
 *   `meals` how many meals contribute.
 */
export function mealPlanSource(database, { from, to, mealId = null }, { materialize = true } = {}) {
  const mealRows = mealId != null
    ? database.prepare('SELECT id, recipe_id FROM meals WHERE id = ?').all(mealId)
    : database.prepare('SELECT id, recipe_id FROM meals WHERE date BETWEEN ? AND ? ORDER BY date ASC, id ASC').all(from, to);

  if (materialize) materializeRecipeIngredients(database, mealRows.map((m) => m.id));

  const ownIngredients = database.prepare(`
    SELECT id, meal_id, name, quantity, category FROM meal_ingredients
    WHERE meal_id = ? AND on_shopping_list = 0 ORDER BY position, id
  `);
  const hasAny = database.prepare('SELECT 1 FROM meal_ingredients WHERE meal_id = ? LIMIT 1');
  const fromRecipe = database.prepare(
    'SELECT name, quantity, category FROM recipe_ingredients WHERE recipe_id = ? ORDER BY id ASC',
  );

  const ingredients = [];
  for (const meal of mealRows) {
    if (!materialize && meal.recipe_id && !hasAny.get(meal.id)) {
      for (const ing of fromRecipe.all(meal.recipe_id)) ingredients.push({ id: null, meal_id: meal.id, ...ing });
      continue;
    }
    ingredients.push(...ownIngredients.all(meal.id));
  }

  const rows = aggregateMealIngredients(ingredients);
  return { ingredients, rows, meals: new Set(ingredients.map((i) => i.meal_id)).size };
}
