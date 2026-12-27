/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 *
 * Draws new stock readings (#1688) over the page without loading it again.
 */

import { api } from '/api.js';
import { state } from './state.ts';
import { stillShown } from './errors.ts';
import { renderRecipeList } from './views/list.ts';
import { renderIngredientSections } from './views/detail.ts';
import type { Recipe } from './types.ts';

/** The ingredient sections of these recipes, then rows, chip and filter. */
export function redrawStock(recipes: Iterable<Recipe>) {
  for (const recipe of recipes) renderIngredientSections(recipe);
  renderRecipeList();
}

let latestRead = 0;

/**
 * Stock moved (take from pantry, or its undo): copy the server's new readings
 * onto the loaded recipes. A failed read keeps the page as it is - the booking
 * stands, and the next visit shows it. Only the answer to the latest read counts:
 * a take and its undo each read, and the first answer may arrive last (#3816).
 */
export async function refreshPantryStock(owner: HTMLElement | null) {
  latestRead += 1;
  const read = latestRead;
  let fresh: Recipe[];
  try {
    fresh = (await api.get('/recipes')).data ?? [];
  } catch {
    return;
  }
  if (read !== latestRead || !stillShown(owner)) return;
  const byId = new Map(fresh.map((recipe) => [recipe.id, recipe]));
  const changed: Recipe[] = [];
  for (const recipe of state.recipes) {
    const next = byId.get(recipe.id);
    if (!next) continue;
    const status = new Map((next.ingredients ?? []).map((ing) => [ing.id, ing.pantry_stock_status]));
    let moved = false;
    for (const ing of recipe.ingredients ?? []) {
      if (!status.has(ing.id) || status.get(ing.id) === ing.pantry_stock_status) continue;
      ing.pantry_stock_status = status.get(ing.id);
      moved = true;
    }
    if (!moved) continue;
    recipe.cookability = next.cookability;
    changed.push(recipe);
  }
  if (changed.length) redrawStock(changed);
}
