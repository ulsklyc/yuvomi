/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { servingsFactor } from '/utils/scale-quantity.ts';
import type { Recipe, RecipesHooks, RecipesModuleState, RecipesPageState } from './types.ts';

/** The module lets of recipes.js, as fields: the parts read and write them here. */
export const recipesMod: RecipesModuleState = {
  _container: null,
  /** Wer angemeldet ist ("als gegessen erfassen", #1327). */
  _userId: null,
  _userName: null,
  /** Laufende Nummer fuer die Label-IDs der Portionen-Stepper (Spalte + Blatt). */
  _stepperSeq: 0,
  /** Handle des geteilten Suchfelds (setValue/clear), gesetzt in render(). */
  _search: null,
  /** Handle von Liste + Detail (utils/master-detail.ts), gesetzt in render(). */
  _md: null,
  /** Das Rezept, das die Detailspalte zuletzt gezeichnet hat (renderRecipePane). */
  _paneId: null,
};

/** Calls from a lower part into a higher one; index.ts fills them on import. */
export const recipesHooks: RecipesHooks = {
  onSplitClick: null,
  openRecipeFromQuery: null,
};

/**
 * Rezepte, deren Loeschen gerade im Ruecknahme-Fenster steht: sie stehen noch
 * in `state.recipes` (Rueckgaengig stellt sie zurueck), aber nicht mehr in der
 * Liste. Ein Neuzeichnen in diesem Fenster - etwa nach "gibt es nicht mehr"
 * an einem ANDEREN Rezept - baut die Liste ohne sie (Codex an #2001).
 */
export const _pendingDeleteIds = new Set<number>();

export const state: RecipesPageState = {
  recipes: [],
  categories: [],
  // Einkaufslisten für „Auf die Einkaufsliste": nur die Auswahl, keine Artikel.
  lists: [],
  query: '',
  /** Gefangener Fehler des letzten Rezept-Ladevorgangs, sonst null. */
  loadError: null,
  // 'all' | 'native' | 'mealie' | 'tandoor' | ... - Filter-Pille ist nur
  // sichtbar, sobald mindestens ein gespiegeltes Rezept existiert (siehe
  // renderSourceFilter).
  sourceFilter: 'all',
  // "Kochbar": nur Rezepte, deren Zutaten alle bestaetigt vorraetig sind (#1688).
  cookableOnly: false,
  // Rezept-IDs, die im Wochenplan der AKTUELLEN Woche stehen (loadPlannedRecipes).
  plannedRecipeIds: new Set(),
  // Gewaehlte Portionen je Rezept (R24, E12): der Stepper ueber den Zutaten.
  // Fuer den Besuch der Seite, nicht gespeichert - die gespeicherte Zahl ist
  // die des Rezepts. Einplanen und „Auf die Einkaufsliste" nehmen die Wahl mit.
  servingsChoice: new Map(),
  usualIngredients: new Map(),
};

/** Die gewaehlten Portionen eines Rezepts (sonst seine eigenen bzw. 1). */
export function chosenServings(recipe: Recipe) {
  return state.servingsChoice.get(recipe.id) ?? recipe.servings ?? 1;
}

/** Der Faktor der aktuellen Wahl gegenueber den gespeicherten Mengen. */
export function chosenFactor(recipe: Recipe) {
  return servingsFactor(recipe.servings ?? null, chosenServings(recipe));
}
