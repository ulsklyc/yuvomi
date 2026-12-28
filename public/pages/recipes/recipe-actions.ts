/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { DEFAULT_CATEGORY_NAME } from '/utils/shopping-categories.ts';
import { NUTRIENT_KEYS } from '/utils/health-nutrition.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { isAlreadyDeleted, errorSentence } from '/utils/friendly-error.ts';
import { readOnly } from './access.ts';
import { _pendingDeleteIds, state, recipesMod } from './state.ts';
import { renderRecipeList } from './views/list.ts';
import { stillShown, reportError } from './errors.ts';
import { selectOwnRecipe } from './views/select.ts';
import type { Recipe } from './types.ts';
import { showToast } from '/utils/toast-show.ts';

export async function removeRecipe(recipe: Recipe) {
  // Vor dem Ausblenden der Zeile: sonst verschwaende sie, und das
  // Rueckgaengig-Fenster endete im 403.
  if (readOnly()) return;
  const itemEl = recipesMod._container!.querySelector<HTMLElement>(`.recipe-row-item[data-id="${recipe.id}"]`);
  if (itemEl) itemEl.style.display = 'none';
  // Auch jedes Neuzeichnen im Ruecknahme-Fenster laesst das Rezept weg.
  _pendingDeleteIds.add(recipe.id);
  // Steht das Rezept rechts in der Detailspalte, geht es dort mit: sonst
  // zeigte die Spalte ein Rezept, das die Liste schon nicht mehr fuehrt.
  // Rueckgaengig waehlt es wieder aus.
  const wasSelected = recipesMod._md?.selectedId() === String(recipe.id);
  if (wasSelected) {
    recipesMod._md!.clear({ history: 'replace' });
    recipesMod._container?.querySelector<HTMLElement>('#recipes-detail')?.focus();
  }

  scheduleUndoableDelete({
    message: t('recipes.deleted'),
    commit: async ({ keepalive }) => {
      try {
        await api.delete(`/recipes/${recipe.id}`, { keepalive });
      } catch (err) {
        _pendingDeleteIds.delete(recipe.id);
        // SCHON GELOESCHT IST EIN ERFOLG (#1909): ein anderes Haushaltsmitglied
        // war schneller. Rezepte haben keine Sichtbarkeit, und ein
        // gespiegeltes Rezept weist DELETE vorher mit 403 ab - die 404 heisst
        // hier also nur "gibt es nicht mehr". Kein Toast, die Zeile kommt
        // nicht zurueck. Alles andere bleibt ein Fehler.
        if (!isAlreadyDeleted(err, 'recipes_recipe_not_found')) throw err;
      }
      _pendingDeleteIds.delete(recipe.id);
      if (keepalive) return; // Seite verschwindet — kein UI-Refresh mehr
      state.recipes = state.recipes.filter((r) => r.id !== recipe.id);
      renderRecipeList();
    },
    restore: (err) => {
      _pendingDeleteIds.delete(recipe.id);
      if (itemEl) itemEl.style.display = '';
      // Wurde die Liste im Fenster neu gebaut, haengt die alte Zeile nicht
      // mehr: dann steht das Rezept erst mit dem naechsten Bau wieder da.
      if (itemEl?.isConnected === false && stillShown(recipesMod._container)) renderRecipeList();
      if (wasSelected && recipesMod._md?.isSplit()) recipesMod._md.select(recipe.id, { history: 'replace' });
      if (err) showToast(errorSentence(err, 'common.unknownError'), 'danger');
    },
  });
}

export async function duplicateRecipe(recipe: Recipe) {
  if (readOnly()) return;
  const copySuffix = t('recipes.copySuffix');
  const title = `${recipe.title} (${copySuffix})`;
  const notes = recipe.notes || null;
  const preparation = recipe.preparation || null;
  const recipe_url = recipe.recipe_url || null;
  const ingredients = (recipe.ingredients || []).map((ing) => ({
    name: ing.name,
    quantity: ing.quantity || null,
    category: ing.category || DEFAULT_CATEGORY_NAME,
  }));

  const owner = recipesMod._container;
  try {
    // Die Kopie nimmt die Portionen mit: ihre Mengen gelten fuer dieselbe Zahl.
    const res = await api.post('/recipes', { title, notes, preparation, recipe_url, servings: recipe.servings ?? null, ingredients,
      // Und die Werte je Portion (#1327), `null` wie 0 unveraendert.
      ...Object.fromEntries(NUTRIENT_KEYS.map((key) => [`nutrition_${key}`, recipe[`nutrition_${key}`] ?? null])) });
    state.recipes.push(res.data);
    renderRecipeList();
    // Die Kopie ist das, was man als Naechstes bearbeitet: in der Spalte steht
    // sie deshalb gleich rechts.
    if (res.data?.id != null) selectOwnRecipe(res.data.id);
    showToast(t('recipes.duplicated'), 'success');
  } catch (err) {
    reportError(err, { owner });
  }
}
