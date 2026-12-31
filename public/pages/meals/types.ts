/**
 * Types of the meals page: the rows the meals, recipes and shopping APIs answer with
 * and the page state. The rows follow server/routes/meals.ts (the week read with its
 * recipe and cook columns), server/routes/recipes.ts and the shopping lists and
 * categories of /shopping.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import type { captureModalContext } from '/components/modal/index.ts';

/** The dialog a request belongs to (captureModalContext() before the request). */
export type ModalContext = ReturnType<typeof captureModalContext>;

/** An ingredient of a meal or a recipe. */
export interface MealIngredient {
  id?: number;
  name: string;
  quantity?: string | null;
  category?: string | null;
  on_shopping_list?: number | boolean;
}

/** A meal of the week (GET /meals), with the columns of its recipe and its cook. */
export interface Meal {
  id: number;
  date: string;
  meal_type: string;
  title: string;
  notes?: string | null;
  recipe_url?: string | null;
  recipe_id?: number | null;
  recipe_has_image?: number | boolean | null;
  recipe_has_own_image?: number | boolean | null;
  recipe_image_version?: string | number | null;
  recipe_ingredient_count?: number | null;
  ingredients: MealIngredient[];
  recurrence_template_id?: number | null;
  recurrence_end_date?: string | null;
  recurrence_cook_user_id?: number | null;
  cook_user_id?: number | null;
  cook_name?: string | null;
  cook_color?: string | null;
  has_reminder?: boolean;
  /** Own start time `HH:MM` and duration (#2676); `null`: the default of the meal type. */
  start_time?: string | null;
  duration_minutes?: number | null;
  /** The two of the series; `null` without one, or when it has none. */
  recurrence_start_time?: string | null;
  recurrence_duration_minutes?: number | null;
}

/** A caller's reminder attached to a planned meal (`GET /reminders?entity_type=meal&entity_id=<id>`). */
export interface MealReminder {
  id?: number;
  remind_at: string;
  note?: string | null;
}

/** A recipe of the rail (GET /recipes). */
export interface Recipe {
  id: number;
  title: string;
  notes?: string | null;
  recipe_url?: string | null;
  servings?: number | null;
  source?: string;
  meal_types?: string[] | null;
  ingredients?: MealIngredient[];
  has_own_image?: number | boolean | null;
  provider_has_image?: number | boolean | null;
  provider_account_name?: string | null;
  provider_updated_at?: string | null;
  nutrition_energy_kcal?: number | null;
  nutrition_fat_g?: number | null;
  nutrition_saturated_fat_g?: number | null;
  nutrition_carbs_g?: number | null;
  nutrition_sugar_g?: number | null;
  nutrition_protein_g?: number | null;
  nutrition_salt_g?: number | null;
  nutrition_fiber_g?: number | null;
  [key: string]: unknown;
}

/** A shopping list, the target of a transfer. */
interface ShoppingList {
  id: number;
  name: string;
}

/** A shopping category for the ingredient rows. */
interface ShoppingCategory {
  id?: number;
  name: string;
}

/** A member of the household, for the cook picker (#1679). */
interface HouseholdMember {
  id: number;
  display_name?: string;
  avatar_color?: string | null;
  avatar_data?: string | null;
}

/** How the meal dialog was opened (openMealModal): a new meal for a slot, or a meal to edit. */
export type MealModalOptions =
  | { mode: 'create'; date?: string; mealType?: string; meal?: undefined; recipeId?: number; fromSlot?: boolean }
  | { mode: 'edit'; date?: string; mealType?: string; meal: Meal; recipeId?: undefined; fromSlot?: undefined };

/** The open meal dialog: its options, and what the save compares with. */
type MealModalState = MealModalOptions & {
  cookTouched: boolean;
  /** `undefined`: there is one, and it is not loaded (yet). */
  initialReminder: MealReminder | null | undefined;
};

export interface MealsPageState {
  currentWeek: string | null;
  weekStart: number;
  meals: Meal[];
  recipes: Recipe[];
  lists: ShoppingList[];
  categories: ShoppingCategory[];
  members: HouseholdMember[];
  modal: MealModalState | null;
  visibleMealTypes: string[];
  loadError: unknown;
}

export interface MealsPageVars {
  _container: HTMLElement | null;
  _userId: number | null;
  _userName: string | null;
  _railSettled: boolean;
  _dragRecipeId: number | null;
  _suppressNextClick: boolean;
}

/** Functions of a higher part that a lower part calls; index.ts installs them (`mealsHooks`). */
export interface MealsHooks {
  renderWeekGrid: (() => void) | null;
  renderRecipeSidebar: (() => void) | null;
  openMealModal: ((opts: MealModalOptions) => void) | null;
}
