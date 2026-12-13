/**
 * Planning without the screen: where a recipe from the rail goes, the random plan and the name suggestions.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { recipeSupportsMealType, recipeAllowsMealType } from '/shared/recipe-meal-types.js';
import { mealPayloadFromRecipe } from '/utils/recipe-to-meal.js';
import { MEAL_TYPE_KEYS } from '/utils/meal-types.js';
import { addDays } from './common.ts';
import type { Meal, Recipe } from './types.ts';

/** The fields of a planned meal the plan helpers compare. */
type PlannedSlot = Pick<Meal, 'date' | 'meal_type'>;

// --------------------------------------------------------
// Rezept einplanen ohne Ziehen (Re-Kritik 2026-09-28, A4 P1-1)
// --------------------------------------------------------

/**
 * Die Mahlzeit, die zur Uhrzeit passt: morgens Fruehstueck, mittags
 * Mittagessen, danach Abendessen. Der Zwischensnack ist nie die Vermutung -
 * er ist die Ausnahme, die man bewusst waehlt.
 */
function mealTypeForHour(hour: number) {
  if (hour < 10) return 'breakfast';
  if (hour < 15) return 'lunch';
  return 'dinner';
}

/**
 * Wohin ein Rezept aus der Spalte geplant wird, wenn es nicht gezogen,
 * sondern angetippt wird.
 *
 * Mahlzeit: die zur Uhrzeit, sofern sie sichtbar ist und das Rezept sie
 * erlaubt; sonst die naechste passende danach, sonst die erste passende. Tag:
 * heute, wenn heute in der sichtbaren Woche liegt, sonst deren Montag - und
 * von dort der erste Tag, an dem diese Mahlzeit noch frei ist. Ist die Woche
 * voll, bleibt es beim ersten Tag; der Dialog laesst beides aendern.
 *
 * @returns {{date: string, mealType: string}}
 */
export function railRecipeTarget({ recipe, weekStart, today, hour, visibleMealTypes, meals }: {
  recipe: Partial<Recipe>; weekStart: string; today: string; hour: number; visibleMealTypes: string[]; meals: PlannedSlot[];
}) {
  const visible = MEAL_TYPE_KEYS.filter((key) => visibleMealTypes.includes(key));
  const allowed = visible.filter((key) => recipeAllowsMealType(recipe, key));
  const pool = allowed.length ? allowed : (visible.length ? visible : ['lunch']);
  const wanted = mealTypeForHour(hour);
  const rank = (key: string) => MEAL_TYPE_KEYS.indexOf(key);
  const mealType = pool.includes(wanted)
    ? wanted
    : (pool.find((key) => rank(key) > rank(wanted)) ?? pool[0]);

  const week = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const days = week.includes(today) ? week.slice(week.indexOf(today)) : week;
  const taken = (date: string) => meals.some((m) => m.date === date && m.meal_type === mealType);
  const date = days.find((d) => !taken(d)) ?? days[0];
  return { date, mealType };
}

/**
 * Vorschlaege fuer das Namensfeld: gespeicherte Rezepte zuerst (sie bringen
 * Zutaten und den Weg zum Einkauf mit), dahinter die Namen frueherer
 * Mahlzeiten, die kein gleichnamiges Rezept schon abdeckt. Ein Rezept wird ueber
 * einen Wortteil gefunden, nicht nur ueber den Anfang - "ridge" findet
 * "Porridge"; was mit der Eingabe beginnt, steht vorn.
 *
 * @returns {Array<{title: string, recipeId: number|null}>}
 */
export function mealTitleSuggestions(
  query: string,
  recipes: Pick<Recipe, 'id' | 'title'>[],
  history: ({ title?: string | null } | null | undefined)[] | null | undefined,
  limit = 8,
) {
  const norm = (v: unknown) => String(v ?? '').toLocaleLowerCase();
  const needle = norm(query).trim();
  if (!needle) return [];
  const recipeHits = recipes
    .filter((r) => norm(r.title).includes(needle))
    .sort((a, b) => (norm(a.title).startsWith(needle) ? 0 : 1) - (norm(b.title).startsWith(needle) ? 0 : 1)
      || String(a.title).localeCompare(String(b.title)))
    .map((r) => ({ title: r.title, recipeId: r.id }));
  const seen = new Set(recipeHits.map((h) => norm(h.title)));
  const historyHits = [];
  for (const h of history ?? []) {
    const title = h?.title;
    if (!title || seen.has(norm(title))) continue;
    seen.add(norm(title));
    historyHits.push({ title, recipeId: null });
  }
  return [...recipeHits, ...historyHits].slice(0, limit);
}

export function buildRandomMealAssignments({ weekStart, visibleMealTypes, meals, recipes, replaceExisting = false, pick = Math.random }: {
  weekStart: string; visibleMealTypes: string[]; meals: (PlannedSlot & Pick<Meal, 'id'> & Partial<Meal>)[]; recipes: Recipe[];
  replaceExisting?: boolean; pick?: () => number;
}) {
  const assignments: { date: string; mealType: string; recipe: Recipe; payload: ReturnType<typeof mealPayloadFromRecipe> }[] = [];
  const deleteMealIds: number[] = [];
  const previousDayByMealType = new Map<string, number>();
  let hasOpenSlot = false;
  let hasCompatibleSlot = false;

  for (let dayOffset = 0; dayOffset < 7; dayOffset++) {
    const date = addDays(weekStart, dayOffset);
    let previousRecipeIdSameDay: number | null = null;
    for (const mealType of visibleMealTypes) {
      const slotMeals = meals.filter((meal) => meal.date === date && meal.meal_type === mealType);
      if (!replaceExisting && slotMeals.length) continue;
      hasOpenSlot = true;
      const compatible = recipes.filter((recipe) => recipeSupportsMealType(recipe, mealType));
      if (!compatible.length) continue;
      hasCompatibleSlot = true;
      const blockedIds = new Set([previousRecipeIdSameDay, previousDayByMealType.get(mealType)].filter(Boolean));
      const preferred = compatible.filter((recipe) => !blockedIds.has(recipe.id));
      const pool = preferred.length ? preferred : compatible;
      const index = Math.floor(Math.max(0, Math.min(0.999999, Number(pick()) || 0)) * pool.length);
      const recipe: Recipe = pool[index] || pool[0];
      assignments.push({
        date,
        mealType,
        recipe,
        payload: mealPayloadFromRecipe(recipe, date, mealType),
      });
      previousRecipeIdSameDay = recipe.id;
      previousDayByMealType.set(mealType, recipe.id);
      if (replaceExisting) deleteMealIds.push(...slotMeals.map((meal) => meal.id));
    }
  }

  const reason = assignments.length
    ? null
    : !hasOpenSlot
      ? 'week_full'
      : !hasCompatibleSlot
        ? 'no_compatible_recipes'
        : 'no_assignments';

  return { assignments, deleteMealIds: [...new Set(deleteMealIds)], reason };
}
