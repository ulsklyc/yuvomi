/**
 * Module: importing a meal plan from a recipe provider (#1411)
 * Purpose: what the plan entries of a provider become in Yuvomi's meal plan.
 *          Reading them is the adapter's part (`listMealPlan()`), writing them
 *          the route's (POST /meals/import-plan): it owns the rule for an
 *          occupied slot, the same one as apply-plan with `skip_occupied`.
 *
 *          An import, not a sync: nothing goes back to the provider, and a meal
 *          that was imported is the household's own from then on.
 * Dependencies: server/api/formats.ts, server/services/meals-fields.js, server/services/meals-slices.ts
 */

import type { get } from '../db.js';
import { MAX_TEXT, MAX_TITLE } from '../api/formats.ts';
import { MEAL_TYPES } from './meals-fields.js';
import { visibleMealTypes } from './meals-slices.ts';

type Connection = ReturnType<typeof get>;

/** One entry of a provider's plan, as an adapter's `listMealPlan()` returns it. */
export type PlanEntry = {
  date: string;
  entryType: string;
  title: string;
  text: string;
  recipeId: string | null;
  recipeName: string;
  /** Planned for a week, without a day of its own. */
  wholeWeek: boolean;
};

type RecipeRow = { id: number; title: string; notes: string | null; recipe_url: string | null };
type IngredientRow = { name: string; quantity: string | null; category: string | null };

type PlanAssignment = {
  date: string;
  meal_type: string;
  title: string;
  notes: string | null;
  recipe_url: string | null;
  recipe_id: number | null;
  ingredients: IngredientRow[];
  /** The entry names a recipe that is not in the mirror. */
  unlinked: boolean;
};

/** The longest range one import reads. */
export const MAX_IMPORT_DAYS = 31;

/**
 * How long an import waits for the recipes. A first or a full refresh fetches
 * every recipe one by one; a reverse proxy gives up on the request after a
 * minute, and the page would show an error for meals that did arrive.
 */
export const REFRESH_WAIT_MS = 20_000;

/** The enabled connections whose provider keeps a meal plan Yuvomi can read. */
export function planAccounts(db: Connection) {
  return db.prepare(
    "SELECT * FROM recipe_provider_accounts WHERE enabled = 1 AND provider = 'mealie' ORDER BY id",
  ).all() as { id: number; provider: string }[];
}

function firstLine(text: string) {
  return text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? '';
}

/**
 * The entries as assignments for the plan. A type Yuvomi has no slot for (side,
 * dessert, drink) is counted, never guessed; so are a type the household does not
 * show, an entry for a whole week and one that names nothing.
 */
export function planAssignments(
  db: Connection,
  accountId: number,
  entries: PlanEntry[],
  { from, to }: { from: string; to: string },
) {
  const recipeOf = db.prepare(
    'SELECT id, title, notes, recipe_url FROM recipes WHERE provider_account_id = ? AND provider_recipe_id = ?',
  );
  const ingredientsOf = db.prepare(
    'SELECT name, quantity, category FROM recipe_ingredients WHERE recipe_id = ? ORDER BY id ASC',
  );
  const assignments: PlanAssignment[] = [];
  const skipped = { unsupported: 0, hidden: 0, weekly: 0, empty: 0 };
  const visible = visibleMealTypes(db);

  for (const entry of entries) {
    if (entry.wholeWeek) {
      skipped.weekly += 1;
      continue;
    }
    if (entry.date < from || entry.date > to) continue;
    if (!(MEAL_TYPES as readonly string[]).includes(entry.entryType)) {
      skipped.unsupported += 1;
      continue;
    }
    // A type the household switched off is drawn nowhere: the meal would be there unseen.
    if (!visible.includes(entry.entryType)) {
      skipped.hidden += 1;
      continue;
    }
    const recipe = entry.recipeId
      ? recipeOf.get(accountId, entry.recipeId) as RecipeRow | undefined
      : undefined;
    const title = (recipe?.title || entry.title.trim() || entry.recipeName.trim() || firstLine(entry.text)).slice(0, MAX_TITLE);
    if (!title) {
      skipped.empty += 1;
      continue;
    }
    const text = entry.text.trim();
    assignments.push({
      date: entry.date,
      meal_type: entry.entryType,
      title,
      notes: ((text === title ? '' : text) || recipe?.notes || '').slice(0, MAX_TEXT) || null,
      recipe_url: recipe?.recipe_url ?? null,
      recipe_id: recipe?.id ?? null,
      ingredients: recipe ? ingredientsOf.all(recipe.id) as IngredientRow[] : [],
      unlinked: Boolean(entry.recipeId) && !recipe,
    });
  }
  return { assignments, skipped };
}
