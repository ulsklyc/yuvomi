/**
 * Module: Seed extension for the page golden master (test/test-page-golden.js)
 * Purpose: the matrix seed and the overview extras fill what the overview and
 *          the search read. A page reads more: the health page draws vitals,
 *          lab reports, the cycle and prevention, which no reader of
 *          `GET /dashboard` or `GET /search` touches; the tasks page draws a
 *          series with its reminder in its edit dialog. Without rows there the
 *          master of each of these areas holds only its empty state, and a cut
 *          could break the charts, the tables, the due list and the recurrence
 *          fields unseen.
 *
 * The rows belong to the admin (private), so the other roles keep drawing the
 * page without them: their masters show what a person without such data sees.
 * They come straight into the database, like the matrix seed: the reminders a
 * write through the routes would add (cycle and prevention reminders) would
 * otherwise show up in the calendar and on the overview.
 *
 * It runs after `seedOverviewExtras()` on the same database and only inserts;
 * no id of an earlier row moves.
 */

/**
 * The statements this seed uses; `get` only on an INSERT ... RETURNING id.
 * @typedef {{ prepare: (sql: string) => { run: (...params: unknown[]) => unknown, get: (...params: unknown[]) => { id: number } } }} Database
 */

/**
 * @param {{ db: Database, ids: Record<string, number>,
 *           shift: (key: string, days: number) => string,
 *           dates: { today: string } }} options
 */
export function seedPageExtras({ db, ids, shift, dates }) {
  seedHealthPage({ db, ids, shift, dates });
  seedTasksPage({ db, ids, shift, dates });
  seedDocumentsPage({ db, ids });
  seedSplitExpensesPage({ db, ids, shift, dates });
  seedMealsPage({ db, ids, shift, dates });
}

/**
 * Vitals over the last two weeks (blood pressure with pulse, weight, glucose),
 * one lab report with a value out of range, three cycles with a day log, and
 * two prevention records with their next due dates.
 * @param {{ db: Database, ids: Record<string, number>,
 *           shift: (key: string, days: number) => string,
 *           dates: { today: string } }} options
 */
function seedHealthPage({ db, ids, shift, dates }) {
  const admin = ids.admin;
  const day = (/** @type {number} */ offset) => shift(dates.today, offset);

  const insertVital = db.prepare(`
    INSERT INTO health_vitals (user_id, type, value_num, value_num2, value_num3, unit, measured_at, visibility)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'private')
  `);
  // Distinct values a day, so the chart, the trend and the latest reading
  // each decide something.
  [[-13, 132, 86, 74], [-9, 128, 84, 70], [-5, 125, 81, 68], [-2, 121, 79, 66], [0, 118, 77, 64]]
    .forEach(([offset, sys, dia, pulse]) => insertVital.run(admin, 'bp', sys, dia, pulse, 'mmHg', `${day(offset)}T07:30`));
  [[-12, 81.4], [-6, 80.9], [-1, 80.2]]
    .forEach(([offset, kg]) => insertVital.run(admin, 'weight', kg, null, null, 'kg', `${day(offset)}T07:15`));
  insertVital.run(admin, 'glucose', 96, null, null, 'mg/dL', `${day(-3)}T08:00`);

  const report = db.prepare(`
    INSERT INTO health_lab_reports (user_id, report_date, lab_name, visibility) VALUES (?, ?, 'golden.lab', 'private') RETURNING id
  `).get(admin, day(-20)).id;
  const insertResult = db.prepare(`
    INSERT INTO health_lab_results (report_id, analyte, value_num, unit, ref_low, ref_high, flag) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  insertResult.run(report, 'golden.ldl', 162, 'mg/dL', null, 130, 'high');
  insertResult.run(report, 'golden.hba1c', 5.4, '%', 4, 5.7, 'normal');
  insertResult.run(report, 'golden.ferritin', 18, 'ng/mL', 30, 400, 'low');

  const insertPeriod = db.prepare(`
    INSERT INTO cycle_periods (user_id, start_date, end_date, visibility) VALUES (?, ?, ?, 'private')
  `);
  // Cycles of 28 and 29 days; the last one started 9 days ago.
  [[-66, -62], [-37, -33], [-9, -5]].forEach(([start, end]) => insertPeriod.run(admin, day(start), day(end)));
  db.prepare(`
    INSERT INTO cycle_day_logs (user_id, log_date, flow, mood, visibility) VALUES (?, ?, 'light', 'calm', 'private')
  `).run(admin, day(-7));

  const insertType = db.prepare(`
    INSERT INTO health_prevention_types (name, kind, default_interval_months, icon, sort_order) VALUES (?, ?, ?, ?, ?) RETURNING id
  `);
  const tetanus = insertType.get('golden.tetanus', 'vaccination', 120, 'syringe', 1).id;
  const dental = insertType.get('golden.dental', 'checkup', 6, 'stethoscope', 2).id;
  const insertRecord = db.prepare(`
    INSERT INTO health_prevention_records (user_id, type_id, given_on, dose_number, visibility, created_by)
    VALUES (?, ?, ?, ?, 'private', ?)
  `);
  insertRecord.run(admin, tetanus, day(-1200), 3, admin);
  // Due in about 80 days: its reminder (30 days before) lies past every window
  // the overview and the calendar draw, so their masters stay as they were.
  insertRecord.run(admin, dental, day(-100), null, admin);
}

/**
 * One yearly series of the admin's own with a reminder: the edit dialog of the
 * tasks page then draws its recurrence and reminder fields filled. It starts in
 * 30 days, so the task scope keeps it out of every count of the overview
 * (`openTaskCount` counted it as an open task) and out of the default list: the
 * state that edits it switches on "planned" first. Due in 60 days, the reminder
 * a day before: past every window the calendar month draws. Not a `goldkiwi`
 * title, so the search masters do not see it either.
 * @param {{ db: Database, ids: Record<string, number>,
 *           shift: (key: string, days: number) => string,
 *           dates: { today: string } }} options
 */
function seedTasksPage({ db, ids, shift, dates }) {
  const admin = ids.admin;
  const task = db.prepare(`
    INSERT INTO tasks (title, category, priority, status, start_date, due_date, due_time, is_recurring, recurrence_rule, visibility, created_by)
    VALUES ('golden.task.yearly', 'household', 'medium', 'open', ?, ?, '09:00', 1, 'FREQ=YEARLY', 'private', ?) RETURNING id
  `).get(shift(dates.today, 30), shift(dates.today, 60), admin).id;
  db.prepare('INSERT INTO task_assignments (task_id, user_id) VALUES (?, ?)').run(task, admin);
  db.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('task', ?, ?, ?)
  `).run(task, `${shift(dates.today, 59)}T09:00:00.000Z`, admin);
}

/**
 * A folder with a subfolder and two documents of the admin's own: one in the
 * subfolder, about the member, with a description and a category of its own;
 * one in the parent folder. The folder browser, the breadcrumb, the category
 * and person facets and the edit dialog then draw something filled. Small
 * fixed contents, fixed stamps (no SQLite clock); names without the search
 * token, so the search masters do not see them; no expiry, so the overview
 * countdowns stay as they were.
 * @param {{ db: Database, ids: Record<string, number> }} options
 */
function seedDocumentsPage({ db, ids }) {
  const admin = ids.admin;
  const stamp = '2026-02-20T10:00:00Z';
  const insertFolder = db.prepare(`
    INSERT INTO family_document_folders (name, parent_id, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?) RETURNING id
  `);
  const folder = insertFolder.get('golden.folder', null, admin, stamp, stamp).id;
  const subfolder = insertFolder.get('golden.subfolder', folder, admin, stamp, stamp).id;
  const insertDocument = db.prepare(`
    INSERT INTO family_documents (name, description, category, visibility, original_name, mime_type, file_size, content_data,
                                  created_by, created_at, updated_at, folder_id, subject_user_id)
    VALUES (?, ?, ?, 'private', ?, 'text/plain', ?, ?, ?, ?, ?, ?, ?)
  `);
  const content = Buffer.from('golden\n', 'utf8');
  insertDocument.run('golden.policy', 'golden.policy.description', 'insurance', 'golden-policy.txt', content.length, content,
    admin, stamp, stamp, subfolder, ids.member);
  insertDocument.run('golden.receipt', null, 'warranty', 'golden-receipt.txt', content.length, content,
    admin, stamp, stamp, folder, null);
}

/**
 * Two groups of the admin's own next to `golden.group` of the overview seed
 * (which keeps its open debts in two currencies and stays first: its stamps
 * come from the SQLite clock, these are fixed and older).
 *
 * A trip with the member (and the member who only reads the budget, as a
 * guest without a share): two expenses in two budget categories (the category
 * filter appears from two on), one paid by each, the payment that evens them
 * out, a monthly series due in 20 days, and the history of all four. Every
 * balance of the trip is zero, so the split balance of the overview stays as
 * it was; the series lies past today, so the scheduler books nothing.
 *
 * An archived group with one expense the admin paid for themself: the archive
 * view draws a group instead of its empty state.
 *
 * Titles without the search token, so the search masters do not see them.
 * The groups get the ids 3 and 4 (after `matrix trip` and `golden.group`).
 * @param {{ db: Database, ids: Record<string, number>,
 *           shift: (key: string, days: number) => string,
 *           dates: { today: string } }} options
 */
function seedSplitExpensesPage({ db, ids, shift, dates }) {
  const { admin, member } = ids;
  const stamp = (/** @type {number} */ day) => `2026-03-0${day}T10:00:00Z`;
  const insertGroup = db.prepare(`
    INSERT INTO expense_groups (name, description, type, status, archived_at, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
  `);
  const insertMember = db.prepare(`
    INSERT INTO expense_group_members (group_id, user_id, role, invited_by, joined_at, created_at) VALUES (?, ?, ?, ?, ?, ?)
  `);
  const insertExpense = db.prepare(`
    INSERT INTO expenses (group_id, title, amount_minor, currency, converted_amount_minor, converted_currency,
                          payer_id, category, budget_category, split_method, expense_date, created_by, created_at, updated_at)
    VALUES (?, ?, ?, 'EUR', ?, 'EUR', ?, 'general', ?, 'equal', ?, ?, ?, ?) RETURNING id
  `);
  const insertSplit = db.prepare(`
    INSERT INTO expense_splits (expense_id, user_id, amount_minor, currency, created_at) VALUES (?, ?, ?, 'EUR', ?)
  `);
  const insertLedger = db.prepare(`
    INSERT INTO expense_ledger_entries (group_id, source_type, source_id, user_id, counterparty_id, amount_minor, currency, memo, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'EUR', ?, ?, ?)
  `);
  const insertActivity = db.prepare(`
    INSERT INTO expense_activity (group_id, actor_id, type, entity_type, entity_id, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  /** An expense split equally, with its ledger rows as the route books them. */
  const expense = (/** @type {number} */ group, /** @type {string} */ title, /** @type {number} */ amount,
    /** @type {number} */ payer, /** @type {string} */ category, /** @type {number[]} */ participants, /** @type {number} */ day) => {
    const id = insertExpense.get(group, title, amount, amount, payer, category, shift(dates.today, day - 11), admin, stamp(day), stamp(day)).id;
    const share = amount / participants.length;
    insertLedger.run(group, 'expense', id, payer, null, amount, title, admin, stamp(day));
    for (const user of participants) {
      insertSplit.run(id, user, share, stamp(day));
      insertLedger.run(group, 'expense', id, user, payer, -share, title, admin, stamp(day));
    }
    insertActivity.run(group, admin, 'expense_created', 'expense', id, JSON.stringify({ title, amount_minor: amount, currency: 'EUR' }), stamp(day));
    return id;
  };

  const trip = insertGroup.get('golden.split.trip', 'golden.split.trip.description', 'travel', 'active', null, admin, stamp(1), stamp(1)).id;
  insertMember.run(trip, admin, 'owner', admin, stamp(1), stamp(1));
  insertMember.run(trip, member, 'admin', admin, stamp(1), stamp(1));
  // Reads the budget only: the read-only view of a group (no tools, rows that open for reading).
  insertMember.run(trip, ids.member_read, 'guest', admin, stamp(1), stamp(1));
  // Admin +40 -20 -10, member +20 -20 -10: the member owes 10.00 until the payment.
  expense(trip, 'golden.split.groceries', 4000, admin, 'food', [admin, member], 2);
  expense(trip, 'golden.split.train', 2000, member, 'transport', [admin, member], 3);
  const settlement = db.prepare(`
    INSERT INTO settlements (group_id, payer_id, payee_id, amount_minor, currency, notes, paid_at, created_by, created_at, updated_at)
    VALUES (?, ?, ?, 1000, 'EUR', 'golden.split.payment', ?, ?, ?, ?) RETURNING id
  `).get(trip, member, admin, stamp(4), admin, stamp(4), stamp(4)).id;
  db.prepare(`
    INSERT INTO settlement_entries (settlement_id, from_user_id, to_user_id, amount_minor, currency, created_at) VALUES (?, ?, ?, 1000, 'EUR', ?)
  `).run(settlement, member, admin, stamp(4));
  insertLedger.run(trip, 'settlement', settlement, member, admin, 1000, 'Settlement payment', admin, stamp(4));
  insertLedger.run(trip, 'settlement', settlement, admin, member, -1000, 'Settlement payment', admin, stamp(4));
  insertActivity.run(trip, admin, 'payment_registered', 'settlement', settlement, JSON.stringify({ amount: '10.00', currency: 'EUR' }), stamp(4));
  const nextRun = shift(dates.today, 20);
  const recurring = db.prepare(`
    INSERT INTO recurring_expenses (group_id, title, amount_minor, currency, payer_id, category, budget_category, split_method,
                                    split_snapshot, frequency, next_run_date, anchor_day, created_by, created_at, updated_at)
    VALUES (?, 'golden.split.rent', 6000, 'EUR', ?, 'general', 'housing', 'equal', ?, 'monthly', ?, ?, ?, ?, ?) RETURNING id
  `).get(trip, admin, JSON.stringify({ participants: [admin, member], splits: [] }), nextRun, Number(nextRun.slice(8, 10)),
    admin, stamp(5), stamp(5)).id;
  insertActivity.run(trip, admin, 'recurring_created', 'recurring_expense', recurring,
    JSON.stringify({ title: 'golden.split.rent', frequency: 'monthly' }), stamp(5));

  const archive = insertGroup.get('golden.split.archive', null, 'event', 'archived', stamp(6), admin, stamp(1), stamp(6)).id;
  insertMember.run(archive, admin, 'owner', admin, stamp(1), stamp(1));
  expense(archive, 'golden.split.party', 1500, admin, 'leisure', [admin], 1);
}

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
 * @param {{ db: Database, ids: Record<string, number>,
 *           shift: (key: string, days: number) => string,
 *           dates: { today: string } }} options
 */
function seedMealsPage({ db, ids, shift, dates }) {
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
