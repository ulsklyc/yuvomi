/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 *
 * "What can I cook?" (#1688): the filter chip and the stock lines of a row and
 * of the detail. All of it reads the server's `recipe.cookability`, which comes
 * from confirmed product matches only (docs/DECISIONS.md, entry 7), and all of
 * it stays away without pantry access.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import type { RecipeCookability } from '/shared/recipe-cookability.ts';
import { pantryAccess } from '../access.ts';
import { state, recipesMod } from '../state.ts';
import { listedRecipes } from '../data.ts';
import type { Recipe } from '../types.ts';

/** The reading of a recipe, or `null` when there is nothing confirmed to say. */
function confirmedReading(recipe: Recipe): RecipeCookability | null {
  const c = recipe.cookability;
  return pantryAccess() !== 'none' && c && c.in_stock_count + c.out_of_stock_count > 0 ? c : null;
}

/**
 * The short word of a list row: cookable, else what is out, else how much is
 * unknown. "Unknown" is never worded as out of stock.
 */
export function recipeRowStockEl(recipe: Recipe) {
  const c = confirmedReading(recipe);
  if (!c) return nothing;
  let status: 'in_stock' | 'out_of_stock' | 'unknown' = 'unknown';
  let text = t('recipes.stockUnknown', { count: c.unknown_count });
  if (c.status === 'ready') {
    status = 'in_stock';
    text = t('recipes.cookableReady');
  } else if (c.status === 'missing') {
    status = 'out_of_stock';
    text = t('recipes.stockOutOfStock', { count: c.out_of_stock_count });
  }
  return html`<span class="recipe-row__stock recipe-row__stock--${status}">${text}</span>`;
}

/** The full breakdown above the ingredients of the detail. */
export function recipeDetailStockSummaryEl(recipe: Recipe) {
  const c = confirmedReading(recipe);
  if (!c) return nothing;
  const parts = [
    [c.in_stock_count, 'recipes.stockInStock', 'in_stock'],
    [c.out_of_stock_count, 'recipes.stockOutOfStock', 'out_of_stock'],
    [c.unknown_count, 'recipes.stockUnknown', 'unknown'],
  ] as const;
  return html`<p class="recipe-detail__cookability">${parts.filter(([count]) => count > 0).map(([count, key, status], i) => html`${i ? ' · ' : nothing}<span class="recipe-detail__cookability-part--${status}">${t(key, { count })}</span>`)}</p>`;
}

/**
 * The "Can cook" chip. Shown once any recipe has a confirmed match, and while
 * it is pressed - so an empty result always has its switch. Drawn by
 * renderRecipeList(), so the count never lags behind the list.
 */
export function renderCookableFilter() {
  const bar = recipesMod._container?.querySelectorAll<HTMLElement>('#recipes-cookable-filters')[0];
  if (!bar) return;
  const recipes = listedRecipes();
  const offered = pantryAccess() !== 'none' && (state.cookableOnly || recipes.some((r) => confirmedReading(r)));
  bar.hidden = !offered;
  if (!offered) state.cookableOnly = false;
  draw(bar, offered ? html`<button type="button" class="filter-chip filter-chip--sm${state.cookableOnly ? ' filter-chip--active' : ''}"
      data-cookable-filter aria-pressed="${state.cookableOnly ? 'true' : 'false'}"><i data-lucide="chef-hat" class="icon-md" aria-hidden="true"></i><span>${t('recipes.cookableReady')}</span><span class="filter-chip__count">${recipes.filter((r) => r.cookability?.status === 'ready').length}</span></button>` : nothing);
}
