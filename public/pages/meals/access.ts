/**
 * May this account write the meal plan, and may a meal go to the shopping list?
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { navModuleAccess } from '/permissions.ts';
import { isModuleDisabled } from '/shell/modules.ts';
import { NUTRIENT_KEYS } from '/utils/health-nutrition.ts';
import { mayTransferMealToShopping } from '/utils/kitchen-transfer.ts';
import { mayWritePath } from '/utils/module-access.ts';
import type { Meal, Recipe } from './types.ts';

/**
 * Darf dieses Konto in den Essensplan schreiben? Regel 1 in
 * utils/module-access.ts. Als Funktion, damit jedes Neuzeichnen neu fragt.
 *
 * WAS BEI `read` BLEIBT: die Woche mit Stepper und „Heute", jede Mahlzeit als
 * Karte mit Typ, Namen, Zutatenzahl, Serien-Zeichen und dem Sprung zum Rezept -
 * und der Tipp auf die Karte, der dann die Leseansicht oeffnet (Regel 9).
 * WAS GEHT: Anlegen (FAB, Tagesknopf, leerer Platz, Leerzustand), Bearbeiten,
 * Loeschen, der Zufallsplan, das Ziehen einer Karte samt Griff (Regel 3) und
 * die Rezept-Spalte - sie ist ein Werkzeug zum Einplanen, und die Rezepte
 * selbst stehen im Rezept-Tab. DER TRANSFER IN DEN EINKAUF geht mit: seine
 * Route kippt `on_shopping_list` im Plan und verlangt deshalb `meals: write`
 * (Regel 8, `mayTransferMealToShopping()`).
 *
 * KEIN WANDTABLETT: ein Display fuehrt `meals` nicht in seiner Scope-Liste
 * (server/display-scopes.js) und erreicht diese Seite nicht; ein
 * `actingAsDisplay()` davor braucht es hier nicht.
 */
export function readOnly() {
  return !mayWritePath('/meals');
}

/**
 * Die `data-action`s des Wochengitters, die NICHT schreiben - eine Positivliste
 * wie in pantry.js und shopping.js: eine morgen ergaenzte Schreib-Aktion ist
 * bei `read` zu, bis sie hier ausdruecklich steht. `transfer-meal` fehlt mit
 * Absicht (siehe oben).
 */
export const READ_SAFE_ACTIONS = new Set(['meal-details', 'open-recipe', 'open-linked-recipe']);

/**
 * Hat die Mahlzeit Zutaten, die noch nicht auf einer Liste stehen, und darf
 * dieses Konto sie dorthin schicken? Dieselbe Regel wie der Wagen der Karte.
 */
export function mealCanTransfer(meal: Meal) {
  const ownCount = meal.ingredients?.length ?? 0;
  const ingDone = meal.ingredients?.filter((i) => i.on_shopping_list).length ?? 0;
  const recipeCount = ownCount === 0 ? (meal.recipe_ingredient_count ?? 0) : 0;
  return (recipeCount > 0 || (ownCount > 0 && ingDone < ownCount)) && mayTransferMealToShopping(meal.id);
}

/**
 * How far this dialog may touch the meal's reminder: 'write' | 'read' | 'none'.
 * `/api/v1/reminders` routes under the `calendar` scope prefix (same rule as
 * `tasks/access.ts#reminderAccess`).
 */
export function reminderAccess() {
  return navModuleAccess('calendar');
}

/** Whether the recipe states at least one of the eight nutrients (0 counts). */
export function hasStatedNutrition(recipe: Recipe | null | undefined): boolean {
  if (!recipe) return false;
  return NUTRIENT_KEYS.some((key) => {
    const val = recipe[`nutrition_${key}`];
    return val !== null && val !== undefined;
  });
}

/** Whether this account may read nutrition entries to show who already logged a meal. */
export function mayReadHealth(): boolean {
  return !isModuleDisabled('health') && navModuleAccess('health') !== 'none';
}

/**
 * Whether a planned meal offers "Log as eaten" (#1328): it must carry a linked
 * recipe that states at least one nutrient, and this account must be allowed to
 * write to the health intake log (independent of `meals` write access).
 */
export function mayLogMeal(meal: Meal, recipe: Recipe | null | undefined): boolean {
  return Boolean(
    meal.recipe_id
    && recipe
    && hasStatedNutrition(recipe)
    && !isModuleDisabled('health')
    && mayWritePath('/health/nutrition/entries/from-meal'),
  );
}
