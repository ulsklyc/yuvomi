/**
 * Golden master page: the meals page (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`) and the rows only it reads (`seed`).
 *          A new page is a new file here plus its masters; see the head of
 *          test/test-page-golden.js.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 7;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/meals/index.js',
  style: '/styles/meals.css',
  states: {
    // No member, child or caregiver state: meals are the household's, and every
    // role that may write draws the admin's page byte for byte. No display state:
    // a display has no meals scope (server/display-scopes.js).
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    // Between phone and desktop (#3274): the width steps of the page sheets.
    'admin-tablet': { role: 'admin', device: 'tablet' },
    // Reads only: no recipe rail, no FAB, no tools menu, a card opens for reading.
    'member-read': { role: 'member_read' },
    'member-none': {
      role: 'member_none',
      console: [/^\[Meals\] loadWeek Fehler: ApiError: Du hast keinen Zugriff auf dieses Modul\.$/],
    },
    'admin-error': {
      role: 'admin',
      stubs: [['GET', '/api/v1/meals', { error: 'Internal server error.', code: 500 }, 500]],
      console: [/^\[Meals\] loadWeek Fehler: ApiError: Internal server error\.$/],
    },
    // The other weeks: the one before is empty, the third after runs from March into April.
    'admin-empty-week': { role: 'admin', actions: ['#week-prev'] },
    'admin-month-change': { role: 'admin', actions: ['#week-next', '#week-next', '#week-next'] },
    // The page's own dialogs (plan E3). The meals of the seed below: 3 the stew from a
    // recipe, 8 the weekly series with its own ingredients.
    'admin-new-meal': { role: 'admin', actions: ['#fab-new-meal'] },
    'admin-detail': { role: 'admin', actions: ['.meal-card__open[data-meal-id="3"]'] },
    'admin-mobile-detail': { role: 'admin', device: 'mobile', actions: ['.meal-card__open[data-meal-id="3"]'] },
    'admin-edit-recipe-meal': { role: 'admin', actions: ['.meal-card__open[data-meal-id="3"]', '#meal-read-edit'] },
    'admin-edit-series': { role: 'admin', actions: ['.meal-card__open[data-meal-id="8"]', '#meal-read-edit'] },
    'admin-randomize': { role: 'admin', actions: ['.popover-menu__item[data-action="randomize-plan"]'] },
    // The choice of the shopping list (the seed has many), before anything is written.
    'admin-transfer': { role: 'admin', actions: ['[data-action="transfer-meal"][data-meal-id="8"]'] },
    'member-read-detail': { role: 'member_read', actions: ['.meal-card__open[data-meal-id="8"]'] },
  },
};

/**
 * A filled week for the meal plan, around the two meals of today that the
 * overview seed already holds (breakfast and lunch): a dinner from a recipe
 * with a cook, a lunch with its own ingredients all on the shopping list and
 * an external recipe link, a breakfast from a second recipe, two dinners in
 * one slot, a weekly series with its own ingredients (one of three on the
 * list) and a snack. Three weeks later one lunch in the week that runs from
 * March into April. Two recipes with ingredients and meal types of their own
 * fill the recipe rail.
 *
 * No row on today: the overview reads today's meals (meals-slices.ts). The
 * series is one week long and its meal of that week is already here:
 * `GET /meals` writes the missing meals of a series as it reads
 * (materializeRecurringMeals), and a meal written by one state would move the
 * ids and the cards of the next. Titles without the search token, so the
 * search masters do not see them.
 * @param {{ db: import('../page-golden-pages.js').Database, ids: Record<string, number>,
 *           shift: (key: string, days: number) => string,
 *           dates: { today: string } }} options
 */
export function seed({ db, ids, shift, dates }) {
  const { admin, member } = ids;
  // The household week starts on Monday (no preference in the seed).
  const monday = shift(dates.today, -((new Date(`${dates.today}T00:00:00Z`).getUTCDay() + 6) % 7));
  const day = (/** @type {number} */ offset) => shift(monday, offset);

  const insertRecipe = db.prepare(`
    INSERT INTO recipes (title, notes, meal_types, servings, created_by) VALUES (?, ?, ?, ?, ?) RETURNING id
  `);
  const insertRecipeIngredient = db.prepare(`
    INSERT INTO recipe_ingredients (recipe_id, name, quantity, category) VALUES (?, ?, ?, ?)
  `);
  const stew = insertRecipe.get('golden.recipe.stew', 'golden.recipe.stew.notes', 'dinner', 4, admin).id;
  insertRecipeIngredient.run(stew, 'golden.ingredient.beef', '500 g', 'Fleisch & Fisch');
  insertRecipeIngredient.run(stew, 'golden.ingredient.carrot', '3', 'Obst & Gemüse');
  insertRecipeIngredient.run(stew, 'golden.ingredient.onion', '2', 'Obst & Gemüse');
  const porridge = insertRecipe.get('golden.recipe.porridge', null, 'breakfast,snack', 2, admin).id;
  insertRecipeIngredient.run(porridge, 'golden.ingredient.oats', '100 g', 'Sonstiges');
  insertRecipeIngredient.run(porridge, 'golden.ingredient.milk', '300 ml', 'Milchprodukte');

  const insertMeal = db.prepare(`
    INSERT INTO meals (date, meal_type, title, notes, recipe_url, recipe_id, recurrence_template_id, cook_user_id, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
  `);
  const insertIngredient = db.prepare(`
    INSERT INTO meal_ingredients (meal_id, name, quantity, category, on_shopping_list) VALUES (?, ?, ?, ?, ?)
  `);
  insertMeal.get(day(0), 'dinner', 'golden.meal.stew', null, null, stew, null, member, admin);
  const soup = insertMeal.get(day(1), 'lunch', 'golden.meal.soup', 'golden.meal.soup.notes', 'https://example.org/golden-soup',
    null, null, null, admin).id;
  insertIngredient.run(soup, 'golden.ingredient.potato', '1 kg', 'Obst & Gemüse', 1);
  insertIngredient.run(soup, 'golden.ingredient.leek', '1', 'Obst & Gemüse', 1);
  insertMeal.get(day(3), 'breakfast', 'golden.meal.porridge', null, null, porridge, null, null, admin);
  insertMeal.get(day(4), 'dinner', 'golden.meal.pizza', null, null, null, null, null, admin);
  insertMeal.get(day(4), 'dinner', 'golden.meal.salad', null, null, null, null, null, admin);

  const saturday = day(5);
  const series = db.prepare(`
    INSERT INTO meal_recurrence_templates (start_date, end_date, weekday, meal_type, title, cook_user_id, created_by)
    VALUES (?, ?, 6, 'dinner', 'golden.meal.weekly', ?, ?) RETURNING id
  `).get(saturday, saturday, admin, admin).id;
  const weekly = insertMeal.get(saturday, 'dinner', 'golden.meal.weekly', null, null, null, series, admin, admin).id;
  insertIngredient.run(weekly, 'golden.ingredient.rice', '250 g', 'Sonstiges', 1);
  insertIngredient.run(weekly, 'golden.ingredient.tofu', '400 g', 'Sonstiges', 0);
  insertIngredient.run(weekly, 'golden.ingredient.pepper', '2', 'Obst & Gemüse', 0);
  insertMeal.get(day(6), 'snack', 'golden.meal.cake', null, null, null, null, null, admin);

  // Wednesday of the week from 30 March to 5 April.
  insertMeal.get(day(23), 'lunch', 'golden.meal.april', null, null, null, null, null, admin);
}
