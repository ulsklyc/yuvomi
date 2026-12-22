/**
 * Rezept -> Mahlzeit: der gemeinsame Payload.
 *
 * Lag als lokale Funktion in `meals.js`, wo drei Wege sie nutzen (Drag&Drop auf
 * einen Slot, der Zufallsplan und der Test-Export). Seit der Rezepte-Tab selbst
 * einplant - „Für wann?" direkt auf der Karte, statt auf `/meals?recipe=<id>` zu
 * navigieren (Critique 2026-07-29) - braucht sie ein zweiter Konsument. Ein
 * geteiltes Util statt eines Cross-Page-Imports: Seiten sind lazy geladene
 * Route-Module, `recipes.js` würde sonst das komplette Mahlzeiten-Modul
 * mitziehen.
 */

import { DEFAULT_CATEGORY_NAME } from '/utils/shopping-categories.js';

type RecipeIngredientInput = {
  name: string;
  quantity?: string | number | null;
  category?: string | null;
};
type RecipeMealInput = {
  id: number;
  title: string;
  notes?: string | null;
  recipe_url?: string | null;
  ingredients?: RecipeIngredientInput[] | null;
};

/**
 * Baut den POST-Body für `/meals` aus einem Rezept.
 *
 * @param recipe   Rezept mit `title`, `notes`, `recipe_url`, `ingredients`
 * @param date     Lokaler Datums-Key (YYYY-MM-DD), siehe utils/date.js
 * @param mealType 'breakfast' | 'lunch' | 'dinner' | 'snack'
 */
export function mealPayloadFromRecipe(recipe: RecipeMealInput, date: string, mealType: string) {
  return {
    date,
    meal_type: mealType,
    title: recipe.title,
    notes: recipe.notes || null,
    recipe_url: recipe.recipe_url || null,
    recipe_id: recipe.id,
    ingredients: (recipe.ingredients || []).map((ingredient) => ({
      name: ingredient.name,
      quantity: ingredient.quantity || null,
      category: ingredient.category || DEFAULT_CATEGORY_NAME,
    })),
  };
}
