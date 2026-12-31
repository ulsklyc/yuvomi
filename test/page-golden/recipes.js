/**
 * Golden master page: the recipes page (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`). No `seed`: see below.
 *          A new page is a new file here plus its masters; see the head of
 *          test/test-page-golden.js.
 *
 * WHAT OTHER PAGES READ OF THE RECIPES, AND WHY THERE IS NO SEED.
 *   - GET /recipes is the recipe rail of the meals page: every meals master (15) lists
 *     every recipe, so one more row would move all of them.
 *   - A confirmed pantry match (`pantry_product_matches`) is the `match_count` of a
 *     product in GET /pantry, on the pantry masters.
 *   - The search reads recipe titles, the overview the recipe of today's meal.
 * THE MASTERS STAND ON THE SEEDS OF OTHER PAGES. The live states draw the rows of
 *   - test/overview-golden-seed.js: nine recipes (`goldkiwi recipe a`-`g` and two
 *     `goldkiwi recipe 0`), no ingredients, and today's meal from `recipe a`;
 *   - test/page-golden/meals.js (`seed`): `golden.recipe.porridge` (id 11) and
 *     `golden.recipe.stew` (id 10, planned this week), with ingredients, meal types and
 *     servings, and the week of meals that marks the stew as planned;
 *   - test/page-golden/pantry.js (`seed`): the products and batches the stubbed matches
 *     below name (rice 1 / batch 11, peas 3 / batch 14), and the product list of the
 *     match dialog;
 *   - the shopping lists of the matrix and overview seeds (the list choice).
 * A change to one of those seeds moves the masters here as well. The desktop picks the
 * first row itself (the porridge, or the curry of the stubbed list). A mirrored recipe,
 * confirmed pantry matches and the take from the pantry come as stubbed answers shaped like
 * the measured ones (GET /recipes and the take have no 200 schema).
 * Measured: member, child and caregiver draw the admin's page byte for byte, markup and
 * styles, on the seed and on the stubbed list; every one of them writes meals and pantry.
 * No display state: a display has no meals scope (server/display-scopes.js).
 * No state writes: the dialogs stay open without a submit, the one submit (the take) is
 * stubbed; the rows of recipes, ingredients, meals, shopping lists and items, pantry
 * batches (and their quantities), products and matches are the same before and after the
 * suite (counted).
 * No GET route of the page writes (measured: GET /recipes, /pantry, /meals, /shopping,
 * /shopping/categories only read; GET /meals writes the missing meals of a series, and
 * the meals seed's one series already has its meal of this week).
 */

import { computeRecipeCookability } from '../../public/shared/recipe-cookability.ts';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 19;

const STAMP = '2026-03-09T09:30:00Z';

/** A row of the list, the stew of the meals seed (id 10). */
const STEW = '.recipe-row__toggle[data-id="10"]';
/** The detail column on the desktop. */
const PANE = '.recipe-detail--pane';

/**
 * One ingredient as GET /api/v1/recipes answers (measured), with or without a pantry match.
 * @param {number} id
 * @param {number} recipeId
 * @param {string} name
 * @param {string | null} quantity
 * @param {string} category
 * @param {{ id: number, name: string, batch: number } | null} [match]
 * @param {'in_stock' | 'out_of_stock'} [stock] of the matched product
 */
const ingredient = (id, recipeId, name, quantity, category, match = null, stock = /** @type {'in_stock' | 'out_of_stock'} */ ('in_stock')) => ({
  id, recipe_id: recipeId, name, quantity, category, created_at: STAMP, updated_at: STAMP,
  pantry_product_id: match?.id ?? null, pantry_product_name: match?.name ?? null,
  pantry_item_id: match?.batch ?? null, pantry_item_name: match?.name ?? null,
  pantry_stock_status: match ? stock : /** @type {'unknown'} */ ('unknown'),
});

/**
 * One recipe as GET /api/v1/recipes answers (measured): the columns of `recipes` without
 * the image, the creator, the provider account, the ingredients and the source.
 * @param {Record<string, unknown>} fields
 */
const recipe = (fields) => {
  const { ingredients: given = [], ...own } = fields;
  const ingredients = /** @type {ReturnType<typeof ingredient>[]} */ (given);
  const row = {
    id: 0, title: '', notes: null, recipe_url: null, created_by: 1, created_at: STAMP, updated_at: STAMP,
    meal_types: ['breakfast', 'lunch', 'dinner', 'snack'], provider_account_id: null, provider_recipe_id: null,
    provider_updated_at: null, provider_slug: null, provider_has_image: 0, servings: null,
    creator_name: 'Admin', creator_color: '#DB2777', provider_account_name: null, provider_type: null,
    ...own,
  };
  const source = row.provider_account_id ? row.provider_type : 'native';
  return { ...row, ingredients, has_own_image: false, source, cookability: computeRecipeCookability(ingredients) };
};

/** The seed's pantry products (test/page-golden/pantry.js) and their first batch. */
const RICE = { id: 1, name: 'golden.pantry.rice', batch: 11 };
const PEAS = { id: 3, name: 'golden.pantry.peas', batch: 14 };

/**
 * A fuller list, as a stubbed answer: a curry mirrored from a Mealie account (the source
 * filter shows, the recipe reads only), with rice and peas matched to the pantry, so the
 * take button stands; a risotto of the household with one match and one open ingredient;
 * the stew of the meals seed as it is.
 *
 * @type {Array<[string, string, unknown, number]>}
 */
const RICH = [['GET', '/api/v1/recipes', {
  data: [
    recipe({
      id: 21, title: 'golden.recipe.curry', notes: 'golden.recipe.curry.notes', recipe_url: 'https://example.org/golden-curry',
      meal_types: ['dinner'], provider_account_id: 1, provider_recipe_id: 'golden-curry', provider_updated_at: STAMP,
      provider_slug: 'golden-curry', servings: 4, provider_account_name: 'golden.mealie', provider_type: 'mealie',
      ingredients: [
        ingredient(31, 21, 'golden.ingredient.rice', '300 g', 'Sonstiges', RICE),
        ingredient(32, 21, 'golden.ingredient.peas', '1', 'Tiefkühl', PEAS, 'out_of_stock'),
        ingredient(33, 21, 'golden.ingredient.coconut', '400 ml', 'Sonstiges'),
      ],
    }),
    recipe({
      id: 22, title: 'golden.recipe.risotto', meal_types: ['lunch', 'dinner'], servings: 2,
      ingredients: [
        ingredient(34, 22, 'golden.ingredient.rice', '200 g', 'Sonstiges', RICE),
        ingredient(35, 22, 'golden.ingredient.onion', '1', 'Obst & Gemüse'),
        ingredient(36, 22, 'golden.ingredient.stock', '1 l', 'Sonstiges'),
      ],
    }),
    recipe({
      id: 10, title: 'golden.recipe.stew', notes: 'golden.recipe.stew.notes', created_at: '2026-03-09T09:30:10Z',
      updated_at: '2026-03-09T09:30:10Z', meal_types: ['dinner'], servings: 4,
      ingredients: [
        { ...ingredient(1, 10, 'golden.ingredient.beef', '500 g', 'Fleisch & Fisch'), created_at: '2026-03-09T09:30:01Z', updated_at: '2026-03-09T09:30:01Z' },
        { ...ingredient(2, 10, 'golden.ingredient.carrot', '3', 'Obst & Gemüse'), created_at: '2026-03-09T09:30:02Z', updated_at: '2026-03-09T09:30:02Z' },
        { ...ingredient(3, 10, 'golden.ingredient.onion', '2', 'Obst & Gemüse'), created_at: '2026-03-09T09:30:03Z', updated_at: '2026-03-09T09:30:03Z' },
      ],
    }),
  ],
}, 200]];

/**
 * The take from the pantry, as a stubbed answer shaped like the measured one: nothing is
 * written, the next state finds the pantry as it was. The curry's rice comes off, its peas
 * run short, the coconut has no match.
 * @type {Array<[string, string, unknown, number]>}
 */
const TAKE = [
  ['POST', '/api/v1/recipes/21/take-from-pantry', { data: {
    taken: [
      { name: 'golden.ingredient.rice', pantry_product_id: 1, pantry_product_name: 'golden.pantry.rice', quantity_taken: 300, unit: 'g', remaining: 950, short: false },
      { name: 'golden.ingredient.peas', pantry_product_id: 3, pantry_product_name: 'golden.pantry.peas', quantity_taken: 1.5, unit: 'bag', remaining: 0, short: true },
    ],
    skipped: [{ name: 'golden.ingredient.coconut', reason: 'not_matched' }],
    changes: [{ pantry_item_id: 11, quantity_taken: 300 }, { pantry_item_id: 14, quantity_taken: 1.5 }],
  } }, 200],
];

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/recipes/index.js',
  style: '/styles/recipes.css',
  states: {
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    'admin-tablet': { role: 'admin', device: 'tablet' },
    // Reads only, on the fuller list: no add button, no footer in the detail, the pantry
    // matches as text instead of buttons, no take button; the source filter stays.
    'member-read': { role: 'member_read', stubs: RICH },
    'member-none': {
      role: 'member_none',
      console: [/^\[Recipes\] loadRecipes Fehler: ApiError: Du hast keinen Zugriff auf dieses Modul\.$/],
    },
    'admin-error': {
      role: 'admin',
      stubs: [['GET', '/api/v1/recipes', { error: 'Internal server error.', code: 500 }, 500]],
      console: [/^\[Recipes\] loadRecipes Fehler: ApiError: Internal server error\.$/],
    },
    'admin-empty': { role: 'admin', stubs: [['GET', '/api/v1/recipes', { data: [] }, 200]] },
    // The source filter: only the household's own recipes.
    'admin-filter': {
      role: 'admin', stubs: RICH,
      actions: ['#recipes-source-filter .popover-menu__trigger', '[data-source-value="native"]'],
    },
    // "Can cook" pressed with nothing cookable: the chip stays beside the empty result.
    'admin-cookable': { role: 'admin', stubs: RICH, actions: ['[data-cookable-filter]'] },
    // Below the threshold a row opens the read sheet.
    'admin-mobile-detail': { role: 'admin', device: 'mobile', actions: [STEW] },
    // The page's own dialogs (plan E3).
    'admin-new': { role: 'admin', actions: ['#fab-new-recipe'] },
    'admin-edit': { role: 'admin', actions: [STEW, '#recipes-detail-edit'] },
    'admin-match': {
      role: 'admin', stubs: RICH,
      actions: ['.recipe-row__toggle[data-id="22"]', `${PANE} [data-action="match-ingredients"]`],
    },
    // The desktop picks the mirrored curry: its source, its matches, the take button. The
    // take itself is stubbed (the trail holds the POST); its receipt is the warning toast with
    // the undo button, and the second state presses it (#3354).
    'admin-take': { role: 'admin', stubs: [...RICH, ...TAKE], actions: [`${PANE} [data-action="take-from-pantry"]`], shows: '.toast__undo' },
    'admin-take-undo': {
      role: 'admin', stubs: [...RICH, ...TAKE, ['POST', '/api/v1/pantry/take/undo', { data: { restored: 2 } }, 200]],
      actions: [`${PANE} [data-action="take-from-pantry"]`, '.toast__undo'], shows: '.toast--info',
    },
    'admin-to-shopping': { role: 'admin', actions: [STEW, `${PANE} [data-action="to-shopping"]`] },
    'admin-plan': { role: 'admin', actions: [STEW, `${PANE} [data-action="add-to-meals"]`] },
  },
};
