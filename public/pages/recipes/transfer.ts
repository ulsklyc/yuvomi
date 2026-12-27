/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { mayTransferRecipeToShopping, resolveShoppingTarget, announceTransfer, transferMessage } from '/utils/kitchen-transfer.ts';
import { scaledIngredients } from '/utils/scale-quantity.ts';
import { state, chosenFactor, recipesMod } from './state.ts';
import { reportError, stillShown } from './errors.ts';
import { renderRecipeList } from './views/list.ts';
import type { Recipe } from './types.ts';
import { showToast } from '/utils/toast-show.ts';

export async function transferRecipe(recipe: Recipe, btn: HTMLButtonElement | null) {
  // Zweite Linie hinter dem Markup (Regel 2 in utils/module-access.ts).
  if (!mayTransferRecipeToShopping(recipe.id)) return;
  // Vorprüfung, Listenwahl und die Antwort auf „es gibt keine Liste" liegen im
  // geteilten Baustein. Vorher lieh sich diese Stelle `meals.noShoppingLists` -
  // der Text der Rezepte hing damit an einem fremden Modul, und ein Refactor im
  // Essensplan hätte ihn stillschweigend mitgenommen (Audit 2026-07-30, P1-A).
  const target = await resolveShoppingTarget(state.lists);
  if (!target) return;

  if (btn) btn.disabled = true;
  const owner = recipesMod._container;
  try {
    // Die gewaehlten Portionen gehen mit (R24, E12): der Server ersetzt die
    // Mengen je Zutat, Namen und Kategorien bleiben die des Rezepts.
    // Jede Menge nennt die Zeile, zu der sie gehoert (Codex an #2364): hat
    // jemand das Rezept seit dem Laden gespeichert, antwortet der Server 409,
    // statt die Mengen positionsweise auf andere Zutaten zu legen.
    const factor = chosenFactor(recipe);
    const body: { listId: number; quantities?: Array<string | null>; ingredientIds?: Array<number | undefined> } = { listId: target.id };
    if (factor !== 1) {
      body.quantities = scaledIngredients(recipe.ingredients, factor).map((ing) => ing.quantity);
      body.ingredientIds = recipe.ingredients!.map((ing) => ing.id);
    }
    const res = await api.post(`/recipes/${recipe.id}/to-shopping-list`, body);
    const added = res.data?.transferred ?? 0;
    const skipped = res.data?.skipped ?? 0;
    const usualSkipped = Number(res.data?.usual_skipped) || 0;

    if (added > 0) {
      // t() wählt die _one-Form selbst, sobald count numerisch ist (i18n.js).
      // `list` nennt das Ziel: „5 Zutaten übernommen." sagte nicht, in welche der
      // Listen (Critique 2026-07-30, P1).
      //
      // Rücknahme über den geteilten Baustein: dieser Pfad überträgt am meisten
      // auf einmal - eine ganze Zutatenliste - in eine Liste, die der Nutzer
      // gerade nicht ansieht (Audit 2026-07-30, P1-B).
      //
      // Was schon darauf stand, nennt der Satz mit (R23, D2): vorher sagte er
      // "3 Zutaten übernommen" und verschwieg die zwei, die er übersprungen hat.
      const base = transferMessage('recipes.toShoppingSuccess', { added, skipped, list: target.name });
      const message = usualSkipped > 0
        ? `${base} ${t('kitchen.transferUsualSkipped', { count: usualSkipped })}`
        : base;
      announceTransfer({
        message,
        addedIds: res.data?.added_ids ?? [],
      });
    } else if (skipped > 0) {
      showToast(t('kitchen.transferAllPresent'), 'info');
    } else if (usualSkipped > 0) {
      showToast(t('kitchen.transferAllUsual'), 'info');
    } else {
      showToast(t('recipes.toShoppingNoIngredients'), 'info');
    }
  } catch (err: any) {
    reportError(err, { owner, recipeId: recipe.id, listId: target.id });
    if (err?.data?.reason === 'recipes_ingredients_changed') showChangedRecipe(err.data.recipe, owner);
  } finally {
    if (btn) btn.disabled = false;
  }
}

/**
 * Das Rezept, wie der Server es jetzt kennt (409 `recipes_ingredients_changed`
 * traegt es mit): genau dieses eine ersetzen, wie nach dem eigenen Speichern -
 * kein Nachladen der ganzen Liste. Die Portionswahl bleibt; der Nutzer sieht
 * die neuen Zutaten und uebernimmt noch einmal.
 */
export function showChangedRecipe(fresh: Recipe | null, owner: HTMLElement | null) {
  if (!fresh || fresh.id == null || !stillShown(owner)) return;
  const idx = state.recipes.findIndex((r) => r.id === fresh.id);
  if (idx < 0) return;
  state.recipes[idx] = fresh;
  renderRecipeList({ repaint: true });
}
