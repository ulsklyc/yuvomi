/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { openRecipeNarrow } from './views/master-detail.ts';
import { readOnly, READ_SAFE_ACTIONS } from './access.ts';
import { state, recipesMod } from './state.ts';
import { openRecipeModal } from './dialogs/recipe-form.ts';
import { openPantryMatchModal, openPantryBulkMatchModal } from './dialogs/pantry-match.ts';
import { removeRecipe, duplicateRecipe } from './recipe-actions.ts';
import { transferRecipe } from './transfer.ts';
import { planRecipe } from './dialogs/plan.ts';
import { logRecipe } from './dialogs/log-eaten.ts';
import { takeRecipeFromPantry } from './take.ts';
import { toggleUsualIngredient } from './usual-ingredient-actions.ts';
import type { Recipe } from './types.ts';

export async function onSplitClick(e: MouseEvent, list: HTMLElement) {
  // Der Hauptknopf der Zeile: in der Spalte waehlt er aus, darunter oeffnet
  // er das Leseblatt oder das Formular - der Baustein entscheidet ueber open().
  // Auswaehlen und Oeffnen sind Lesen; den Weg ins Formular schliesst
  // openRecipeModal() selbst.
  const main = (e.target as HTMLElement).closest<HTMLElement>('.recipe-row__toggle');
  if (main && list.contains(main)) {
    if (recipesMod._md) recipesMod._md.open(main.dataset.id, main);
    else openRecipeNarrow(main.dataset.id, main);
    return;
  }

  const actionBtn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-action]');
  if (!actionBtn) return;

  // Der eine Riegel fuer alle Aktionen darunter (siehe READ_SAFE_ACTIONS): das
  // Markup nimmt die Affordanz, die Positivliste den Effekt - auch fuer einen
  // Knoten, der einen Rechtewechsel ueberlebt hat.
  if (readOnly() && !READ_SAFE_ACTIONS.has(actionBtn.dataset.action!)) return;

  const run = SPLIT_ACTIONS[actionBtn.dataset.action as keyof typeof SPLIT_ACTIONS];
  if (!run) return;

  const recipeId = Number(actionBtn.dataset.id);
  const recipe = state.recipes.find((r) => r.id === recipeId);
  if (!recipe) return;

  await run(recipe, actionBtn);
}

/**
 * Was eine `data-action` der Seite TUT - eine Tabelle statt einer Kette aus
 * `if`, damit der Riegel davor (`READ_SAFE_ACTIONS` in onSplitClick) an EINER
 * Stelle ueber alle Eintraege urteilt, auch ueber einen, der morgen dazukommt
 * und noch keinen eigenen Riegel traegt. `open-detail` fehlt hier: der
 * Hauptknopf der Zeile ist vorher abgezweigt.
 */
export const SPLIT_ACTIONS = {
  edit: (recipe: Recipe) => openRecipeModal('edit', recipe),
  'match-ingredient': (recipe: Recipe, btn: HTMLElement) => openPantryMatchModal(recipe, btn.dataset.ingredient!),
  'match-ingredients': (recipe: Recipe) => openPantryBulkMatchModal(recipe),
  delete: (recipe: Recipe) => removeRecipe(recipe),
  duplicate: (recipe: Recipe) => duplicateRecipe(recipe),
  'to-shopping': (recipe: Recipe, btn: HTMLButtonElement) => transferRecipe(recipe, btn),
  'add-to-meals': (recipe: Recipe, btn: HTMLButtonElement) => planRecipe(recipe, btn),
  'log-eaten': (recipe: Recipe, btn: HTMLButtonElement) => logRecipe(recipe, btn),
  'take-from-pantry': (recipe: Recipe, btn: HTMLButtonElement) => takeRecipeFromPantry(recipe, btn),
  'toggle-usual-ingredient': (recipe: Recipe, btn: HTMLButtonElement) => toggleUsualIngredient(recipe, btn),
};
