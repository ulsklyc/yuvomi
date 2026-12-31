/**
 * Types of the recipes page: the rows the recipes API answers with and the page state.
 * Rows follow the answers of server/routes/recipes.js (`SELECT r.*` plus creator, source and
 * ingredients with their household pantry match); the fields the page reads are named, the
 * rest stays open.
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import type { onSplitClick } from './actions.ts';
import type { mountMasterDetail } from '/utils/master-detail.ts';
import type { wirePageSearch } from '/utils/page-search.ts';
import type { IngredientStockStatus, RecipeCookability } from '/shared/recipe-cookability.ts';

/** An ingredient of a recipe (GET /recipes, `ingredients`), with its household pantry match. */
export interface RecipeIngredient {
  id?: number;
  name: string;
  quantity?: string | null;
  category?: string | null;
  /** Heading of the group that starts with this ingredient (#2822); null elsewhere. */
  group_title?: string | null;
  pantry_product_id?: number | null;
  pantry_product_name?: string | null;
  pantry_item_id?: number | null;
  pantry_item_name?: string | null;
  pantry_stock_status?: IngredientStockStatus | null;
  [key: string]: any;
}

/** A recipe as GET /recipes, POST /recipes and PUT /recipes/:id answer. */
export interface Recipe {
  id: number;
  title: string;
  notes?: string | null;
  /** How the dish is made: plain text, one step per line. */
  preparation?: string | null;
  recipe_url?: string | null;
  servings?: number | null;
  /** Per portion, typed by the household (#1327); null means not stated. */
  nutrition_energy_kcal?: number | null;
  nutrition_fat_g?: number | null;
  nutrition_saturated_fat_g?: number | null;
  nutrition_carbs_g?: number | null;
  nutrition_sugar_g?: number | null;
  nutrition_protein_g?: number | null;
  nutrition_salt_g?: number | null;
  nutrition_fiber_g?: number | null;
  meal_types?: unknown;
  /** 'native', or the provider of a mirrored recipe ('mealie', 'tandoor', ...). */
  source: string;
  provider_account_name?: string | null;
  provider_has_image?: number | boolean | null;
  provider_updated_at?: string | null;
  has_own_image?: number | boolean | null;
  ingredients?: RecipeIngredient[];
  cookability?: RecipeCookability | null;
  [key: string]: any;
}

/** A shopping list as GET /shopping answers (only what the transfer reads). */
interface ShoppingListChoice {
  id: number;
  name: string;
  [key: string]: any;
}

/** The page state that outlives a visit of the page. */
export interface RecipesPageState {
  recipes: Recipe[];
  categories: Array<{ name: string; [key: string]: any }>;
  lists: ShoppingListChoice[];
  query: string;
  loadError: unknown;
  sourceFilter: string;
  cookableOnly: boolean;
  plannedRecipeIds: Set<number>;
  servingsChoice: Map<number, number>;
  /** Household-wide names marked as usually at home (#3792), keyed by ingredientMatchKey. */
  usualIngredients: Map<string, { id: number; name: string }>;
}

/** The handle of list + detail (utils/master-detail.ts). */
type RecipesMasterDetail = ReturnType<typeof mountMasterDetail>;

/** The handle of the shared search field (utils/page-search.ts). */
type RecipesSearch = ReturnType<typeof wirePageSearch>;

/** The module lets of recipes.js, now fields of `recipesMod`. */
export interface RecipesModuleState {
  _container: HTMLElement | null;
  _userId: number | null;
  _userName: string | null;
  _stepperSeq: number;
  _search: RecipesSearch;
  _md: RecipesMasterDetail | null;
  _paneId: string | null;
}

/** Calls from a lower part into a higher one; index.ts fills them on import. */
export interface RecipesHooks {
  onSplitClick: typeof onSplitClick | null;
  openRecipeFromQuery: (() => void) | null;
}

/** A pantry product as the match dialogs offer it (pantryChoices). */
export interface PantryChoice {
  id: number;
  name: string;
  unit: string;
  total: number;
  places: Array<string | null>;
}

/** The answer of PUT /recipes/:id/ingredient-match. */
export interface IngredientMatchAnswer {
  ingredient_key?: string;
  pantry_product_id: number | null;
  pantry_product_name: string | null;
  pantry_item_id?: number | null;
  pantry_item_name?: string | null;
  pantry_stock_status?: IngredientStockStatus | null;
}

/** A line of the take receipt (POST /recipes/:id/take-from-pantry, `taken`). */
export interface PantryTaken {
  name: string;
  pantry_product_name: string;
  quantity_taken: number;
  short: boolean;
}

/** A skipped ingredient of the take receipt (`skipped`). */
export interface PantrySkipped {
  name: string;
  reason: string;
}

/** The open attempt of a take per recipe (#3288). */
export interface TakeAttempt {
  key: string;
  body: string;
  failedAt: number | null;
}
