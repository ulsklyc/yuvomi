/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { api } from '/api.js';
import { showToast } from '/utils/toast-show.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { ingredientMatchKey } from '/shared/ingredient-match-key.ts';
import { state, recipesMod } from './state.ts';
import { mayManageUsualIngredients } from './access.ts';
import { stillShown } from './errors.ts';
import { renderIngredientSections } from './views/detail.ts';
import type { Recipe } from './types.ts';

/**
 * Setzt oder loescht die "meist zu Hause"-Markierung (#3792) dieser Schreibweise -
 * ueber denselben Weg wie der Einkauf
 * (public/pages/shopping/dialogs/usual-ingredients.ts): `POST`/`DELETE
 * /shopping/usual-ingredients`. Die Markierung gehoert dem Haushalt, nicht
 * diesem Rezept, deshalb aendert sich `state.usualIngredients` fuer JEDES
 * offene Rezept mit derselben Schreibweise - nur dieser eine Abschnitt wird
 * aber neu gezeichnet, dieselbe Zuschnitt-Regel wie `redrawStock`.
 */
export async function toggleUsualIngredient(recipe: Recipe, btn: HTMLButtonElement) {
  // Zweite Linie hinter dem Markup (Regel 2 in utils/module-access.ts).
  if (!mayManageUsualIngredients()) return;
  const name = btn.dataset.ingredient;
  if (!name) return;
  const key = ingredientMatchKey(name);
  if (!key) return;

  const owner = recipesMod._container;
  btn.disabled = true;
  try {
    const marked = state.usualIngredients.get(key);
    if (marked) {
      try {
        await api.delete(`/shopping/usual-ingredients/${marked.id}`);
      } catch (err) {
        // Ein anderes Mitglied war schneller beim Entfernen: derselbe Zustand,
        // den dieser Klick wollte - kein Fehler. `isAlreadyDeleted()` greift hier
        // nicht: `shopping_usual_ingredient_not_found` fehlt in GONE_REASONS
        // (utils/friendly-error.ts) - derselbe Lueckenfund gilt fuer
        // public/pages/shopping/dialogs/usual-ingredients.ts, das denselben
        // Grund schon nennt. Bis das dort behoben ist, prueft dieser Weg den
        // Grund direkt.
        const already = (err as { status?: number; data?: { reason?: string } } | null)?.status === 404
          && (err as { data?: { reason?: string } }).data?.reason === 'shopping_usual_ingredient_not_found';
        if (!already) throw err;
      }
      state.usualIngredients.delete(key);
    } else {
      // Idempotent auf dem normalisierten Schluessel (server/routes/shopping/catalog.ts):
      // schon markiert, kommt dieselbe Zeile zurueck.
      const res = await api.post('/shopping/usual-ingredients', { name });
      const row = res?.data;
      if (row) state.usualIngredients.set(key, { id: row.id, name: row.name });
    }
    if (!stillShown(owner)) return;
    renderIngredientSections(recipe);
  } catch (err) {
    if (!stillShown(owner)) return;
    showToast(errorSentence(err, 'common.errorGeneric'), 'danger');
    btn.disabled = false;
  }
}
