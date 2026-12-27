/**
 * Module: recipe CSV import (#2882)
 * Purpose: decides what each row the client read from a CSV file becomes (new,
 *          renamed, overwrite, skip or error) and writes exactly that. The
 *          preview and the import use the same plan, so they cannot disagree.
 *          The caller wraps applyImport() in one transaction.
 */

import { MAX_TITLE, MAX_TEXT, MAX_SHORT, MAX_PREPARATION } from '../api/formats.ts';
import { MAX_INGREDIENTS } from '../openapi/array-limits.js';
import { normalizeRecipeMealTypes } from '../../public/shared/recipe-meal-types.ts';
import { ingredientMatchKey } from '../../public/shared/ingredient-match-key.ts';

/**
 * @typedef {{ name: string, quantity: string | null }} Ingredient
 * @typedef {{ row: number, title: string, servings?: string, preparation?: string, notes?: string, recipe_url?: string,
 *             meal_types?: string[], extra?: string[], ingredients?: Array<{ name: string, quantity?: string | null }> }} RawRow
 * @typedef {{ row: number, title: string, servings: number | null, ingredients: Ingredient[], notes: string | null,
 *             preparation: string | null, url: string | null, mealTypes: string[] | null, warnings: string[],
 *             fileNotes: string, extra: string[] }} Recipe
 * @typedef {{ row: Recipe & { error?: string }, action: 'create'|'rename'|'overwrite'|'skip'|'error', problem?: string,
 *             id?: number, newTitle?: string }} Planned
 * @typedef {import('../authorize/index.ts').Database} Database
 */

export const MAX_IMPORT_CHARS = 2_000_000;
const DEFAULT_CATEGORY = 'Sonstiges';

/* Text is stored as written, like the recipe editor stores it: every view draws
 * it as text, so a "<to taste>" in a cell stays one. */
const plain = (/** @type {unknown} */ value) => String(value ?? '').replace(/\r\n?/g, '\n').trim();

const oneLine = (/** @type {unknown} */ value) => plain(value).replace(/\s+/g, ' ').trim();

const titleKey = (/** @type {unknown} */ title) => String(title ?? '').normalize('NFC').replace(/\s+/g, ' ').trim().toLocaleLowerCase();

/** @param {string} value */
function isWebLink(value) {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/**
 * One row as it would be stored, or why it cannot be.
 * @param {RawRow} raw
 * @returns {any}
 */
function readRow(raw) {
  const title = oneLine(raw.title);
  const warnings = [];
  const fail = (/** @type {string} */ reason) => ({ row: raw.row, title: title.slice(0, MAX_TITLE), error: reason });
  if (!title) return fail('title_missing');
  if (title.length > MAX_TITLE) return fail('title_long');

  // "4", "4 servings", "4 Portionen"; a range or a word is not a number of portions.
  const servingsText = String(raw.servings ?? '').trim();
  const match = /^(\d{1,2})(?:\s+\p{L}[\p{L}. ]*)?$/u.exec(servingsText);
  if (servingsText && !(match && Number(match[1]) >= 1)) return fail('servings');
  const servings = match ? Number(match[1]) : null;

  const ingredients = (raw.ingredients ?? [])
    .map((/** @type {{ name: string, quantity?: string | null }} */ ing) => ({ name: oneLine(ing.name), quantity: oneLine(ing.quantity) || null }))
    .filter((/** @type {Ingredient} */ ing) => ing.name || ing.quantity);
  if (ingredients.length > MAX_INGREDIENTS) return fail('ingredients_many');
  if (ingredients.some((/** @type {Ingredient} */ ing) => !ing.name || ing.name.length > MAX_TITLE || (ing.quantity?.length ?? 0) > MAX_SHORT)) {
    return fail('ingredient_long');
  }

  const fileNotes = plain(raw.notes);
  const extra = (raw.extra ?? []).map(plain).filter(Boolean);
  let url = String(raw.recipe_url ?? '').trim() || null;
  if (url && !isWebLink(url)) {
    warnings.push('link_in_notes');
    extra.push(plain(url));
    url = null;
  }
  if (url && url.length > MAX_TEXT) return fail('link_long');
  if ((raw.extra ?? []).length) warnings.push('extra_in_notes');
  const allNotes = [fileNotes, ...extra].filter(Boolean).join('\n') || null;
  if ((allNotes?.length ?? 0) > MAX_TEXT) return fail('notes_long');
  const preparation = plain(raw.preparation) || null;
  if ((preparation?.length ?? 0) > MAX_PREPARATION) return fail('preparation_long');

  const mealTypes = raw.meal_types?.length ? normalizeRecipeMealTypes(raw.meal_types) : null;
  return { row: raw.row, title, servings, ingredients, notes: allNotes, fileNotes, extra, preparation, url, mealTypes, warnings };
}

/**
 * @param {Database} database
 * @param {RawRow[]} rawRows
 * @param {'skip'|'overwrite'|'rename'} onDuplicate
 * @returns {Planned[]}
 */
export function planImport(database, rawRows, onDuplicate) {
  /** @type {Map<string, Array<{ id: number, mirrored: boolean }>>} */
  const existing = new Map();
  const stored = /** @type {Array<{ id: number, title: string, provider_account_id: number | null }>} */ (/** @type {unknown} */ (
    database.prepare('SELECT id, title, provider_account_id FROM recipes ORDER BY id').all()));
  for (const r of stored) {
    const key = titleKey(r.title);
    if (!existing.has(key)) existing.set(key, []);
    existing.get(key)?.push({ id: r.id, mirrored: !!r.provider_account_id });
  }
  const inFile = new Set();
  const taken = (/** @type {string} */ key) => existing.has(key) || inFile.has(key);

  return rawRows.map((raw) => /** @type {Planned} */ (decide(raw)));

  /** @param {RawRow} raw */
  function decide(raw) {
    const row = readRow(raw);
    if (row.error) return { row, action: 'error', problem: row.error };
    const key = titleKey(row.title);
    if (!taken(key)) {
      inFile.add(key);
      return { row, action: 'create' };
    }
    if (onDuplicate === 'rename') {
      let n = 2;
      let next;
      do {
        const suffix = ` (${n++})`;
        next = `${row.title.slice(0, MAX_TITLE - suffix.length).trimEnd()}${suffix}`;
      } while (taken(titleKey(next)));
      inFile.add(titleKey(next));
      return { row, action: 'rename', newTitle: next };
    }
    if (inFile.has(key)) return { row, action: 'skip', problem: 'twice_in_file' };
    inFile.add(key);
    if (onDuplicate !== 'overwrite') return { row, action: 'skip', problem: 'exists' };
    const own = (existing.get(key) ?? []).filter((r) => !r.mirrored);
    if (!own.length) return { row, action: 'skip', problem: 'mirrored' };
    if (own.length > 1) return { row, action: 'skip', problem: 'ambiguous' };
    // Leftover text alone must not take the place of the notes the household wrote.
    if (!row.fileNotes && row.extra.length) {
      const before = String(/** @type {any} */ (database.prepare('SELECT notes FROM recipes WHERE id = ?').get(own[0].id)).notes ?? '');
      row.notes = [before, ...row.extra.filter((/** @type {string} */ text) => !`\n${before}\n`.includes(`\n${text}\n`))].filter(Boolean).join('\n');
      if (row.notes.length > MAX_TEXT) return { row, action: 'error', problem: 'notes_long' };
    }
    return { row, action: 'overwrite', id: own[0].id };
  }
}

/**
 * Overwriting keeps the recipe's id, so its photo and meal plan links stay, and
 * replaces only what the file fills: an empty cell wipes nothing.
 * @param {Database} database
 * @param {Planned[]} plan
 * @param {number} userId
 */
export function applyImport(database, plan, userId) {
  const insert = database.prepare(`
    INSERT INTO recipes (title, notes, recipe_url, preparation, meal_types, servings, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const update = database.prepare(`
    UPDATE recipes
    SET notes = COALESCE(?, notes), recipe_url = COALESCE(?, recipe_url), preparation = COALESCE(?, preparation),
        meal_types = COALESCE(?, meal_types), servings = COALESCE(?, servings)
    WHERE id = ?
  `);
  const oldIngredients = database.prepare('SELECT name, category FROM recipe_ingredients WHERE recipe_id = ?');
  const clear = database.prepare('DELETE FROM recipe_ingredients WHERE recipe_id = ?');
  const add = database.prepare('INSERT INTO recipe_ingredients (recipe_id, name, quantity, category) VALUES (?, ?, ?, ?)');

  for (const { row, action, id, newTitle } of plan) {
    if (action !== 'create' && action !== 'rename' && action !== 'overwrite') continue;
    let recipeId = id;
    /** @type {Map<string, string>} */
    let categories = new Map();
    if (action === 'overwrite') {
      update.run(row.notes, row.url, row.preparation, row.mealTypes?.join(',') ?? null, row.servings, id);
      if (!row.ingredients.length) continue;
      // The shopping category the household chose stays with the ingredient.
      categories = new Map(/** @type {Array<{ name: string, category: string }>} */ (oldIngredients.all(id)).map((ing) => [ingredientMatchKey(ing.name), ing.category]));
      clear.run(id);
    } else {
      const added = /** @type {{ lastInsertRowid: number | bigint }} */ (/** @type {unknown} */ (insert.run(newTitle ?? row.title, row.notes, row.url,
        row.preparation, (row.mealTypes ?? normalizeRecipeMealTypes(undefined)).join(','), row.servings, userId)));
      recipeId = Number(added.lastInsertRowid);
    }
    for (const ing of row.ingredients) {
      add.run(recipeId, ing.name, ing.quantity, categories.get(ingredientMatchKey(ing.name)) ?? DEFAULT_CATEGORY);
    }
  }
}

/**
 * The plan as the client reads it.
 * @param {Planned[]} plan
 */
export function importReport(plan) {
  const counts = { create: 0, rename: 0, overwrite: 0, skip: 0, error: 0 };
  const rows = plan.map(({ row, action, problem, newTitle, id }) => {
    counts[action] += 1;
    return {
      row: row.row, title: row.title, action,
      ...(problem ? { problem } : {}),
      ...(newTitle ? { new_title: newTitle } : {}),
      ...(id ? { recipe_id: id } : {}),
      warnings: row.warnings ?? [],
    };
  });
  return { counts, rows };
}
