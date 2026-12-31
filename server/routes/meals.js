/**
 * Modul: Essensplan (Meals)
 * Zweck: REST-API-Routen für Mahlzeiten, Zutaten und Einkaufslisten-Integration
 * Abhängigkeiten: express, server/db.js, server/auth.js
 */

import express from 'express';
import * as db from '../db.js';
import { withTx } from '../db/tx.ts';
import { str, date, collectErrors, MAX_TITLE, MAX_TEXT, MAX_SHORT, DATE_RE } from '../api/formats.ts';
import { addDays, cutSeriesAfter, mealWeekday, pendingOccurrences } from '../services/meal-recurrence.js';
import { todayKey } from '../utils/timezone.js';
import { moveMealReminders } from '../services/meal-reminders.js';
import { asksHouseholdAudience, deniedModules, mayWriteModule } from '../authorize/index.ts';
import { tokenAllows } from '../scopes.js';
import {
  handOverToShoppingList,
  handoverTooLarge,
  handoverTooLargeAnswer,
  leaveOut,
  materializeRecipeIngredients,
  mealPlanSource,
  namesLeftOut,
  shoppingNameKey,
  usualIngredientKeys,
} from '../services/kitchen-handover.js';
import { MEAL_COOK_COLUMNS_SQL, MEAL_COOK_JOIN_SQL, cookField, cookForNewOccurrence, cookRefusal } from '../services/meal-cook.js';
import { validateRequest } from '../api/validate-request.ts';
import { sqlInList } from '../utils/sql-in-list.ts';
import { runDbJob } from '../utils/db-job.ts';
import { SKIPPED_FOR_RESTORE } from '../utils/restore-state.js';
import { createLogger } from '../logger.js';
import { getAdapter } from '../services/recipe-providers/index.js';
import { classifyProviderFailure } from '../services/recipe-providers/failure.js';
import { syncOne } from '../services/recipe-provider-sync.js';
import { MAX_IMPORT_DAYS, REFRESH_WAIT_MS, planAccounts, planAssignments } from '../services/meal-plan-import.ts';

const log = createLogger('Meals');

// Ein unerwarteter Fehler geht an den zentralen Fehlerhandler
// (server/middleware/error-handler.js, 500 `Internal server error.`). Die
// Mahlzeit-Typen und die `scope`-Werte prueft seit #2810 allein das Schema
// (`enum` aus server/services/meals-fields.js), bevor ein Handler laeuft.
const router  = express.Router();

// Haushaltsweit gültige Wochenstartag-Werte, gespiegelt aus preferences.js.
const WEEK_START_DAY = { monday: 1, sunday: 0, saturday: 6 };

// --------------------------------------------------------
// Hilfsfunktionen
// --------------------------------------------------------

/**
 * A path id as the number the schema checked: plain decimal digits with an
 * optional minus, at most MAX_PATH_ID (validateRequest(), #2810). `parseInt`
 * read `7abc` as 7 until the schema stood in front; it lets nothing but digits
 * through now, so `Number` reads the same value. `0`, `-0` and `-1` find no
 * row (404), a leading zero reaches the row.
 * @param {any} req
 * @param {string} [name]
 * @returns {number}
 */
function pathId(req, name = 'id') {
  return Number(req.params[name]);
}

/**
 * Die Rezept-id einer Mahlzeit als Zahl, `null` fuer keine. Das Schema laesst
 * seit #2810 nur eine ganze Zahl, Ziffern-Text (die Altform des Dialogs, auch
 * mit fuehrender Null) und `null` durch; `num()` wies davor alles ab, was
 * keine endliche Zahl ergab, und las `"0x10"` als 16 und `true` als 1.
 * @param {unknown} raw
 * @returns {number|null}
 */
function recipeIdOf(raw) {
  return raw === undefined || raw === null ? null : Number(raw);
}

/** Wochenstartag des Haushalts als JS-getDay()-Wert (0 = So, 1 = Mo, 6 = Sa). */
function householdWeekStartDay() {
  const row = db.get().prepare("SELECT value FROM sync_config WHERE key = 'week_start'").get();
  // Nur eigene Schluessel (#2810): ein gespeicherter Wert `constructor` oder
  // `toString` fand sonst eine Funktion des Prototyps statt keines Eintrags,
  // und jede Wochenansicht antwortete mit 500 (`Invalid time value`).
  return Object.hasOwn(WEEK_START_DAY, row?.value ?? '') ? WEEK_START_DAY[row.value] : 1;
}

/**
 * Gibt den ISO-Datumstring (YYYY-MM-DD) für den Wochenstart einer Woche zurück.
 * Welcher Wochentag das ist, liest der Haushalt aus seinen Einstellungen.
 * @param {string} dateStr - beliebiges Datum der Woche (YYYY-MM-DD)
 */
function weekStart(dateStr) {
  const d        = new Date(dateStr + 'T00:00:00Z');
  const day      = d.getUTCDay();
  const startDay = householdWeekStartDay();
  const diff     = -((day - startDay + 7) % 7);
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

/**
 * Gibt den ISO-Datumstring für den Wochenend-Tag zurück (sechs Tage nach Wochenstart).
 */
function weekEnd(dateStr) {
  const start = weekStart(dateStr);
  const d     = new Date(start + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 6);
  return d.toISOString().slice(0, 10);
}

function insertMealIngredients(mealId, ingredients) {
  const insertIng = db.get().prepare(`
    INSERT INTO meal_ingredients (meal_id, name, quantity, category, position) VALUES (?, ?, ?, ?, ?)
  `);

  ingredients.forEach((/** @type {any} */ ing, /** @type {number} */ position) => {
    insertIng.run(mealId, ing.name, ing.quantity, ing.category || 'Sonstiges', position);
  });
}

/**
 * Gives a meal these ingredients, in this order. One that stays keeps its row, so
 * an undo still open on it finds it by id (#3814, #3856), and its mark: the dialog
 * sends every ingredient again, and an unmarked one would raise the list twice
 * (#2877). Of two with one name, the one with the same amount goes first.
 *
 * A renamed one takes the row at its place, unmarked, if that is free; else it gets a new one.
 * @param {number} mealId
 * @param {{ name: string, quantity: string | null, category: string }[]} ingredients  of sanitizedIngredients()
 */
function replaceMealIngredients(mealId, ingredients) {
  /** @type {{ id: number, name: string, quantity: string | null, on_shopping_list: number }[]} */
  const present = db.get().prepare('SELECT id, name, quantity, on_shopping_list FROM meal_ingredients WHERE meal_id = ? ORDER BY position, id').all(mealId);
  const old = present.map((row) => ({ ...row, key: shoppingNameKey(row.name), free: true }));
  /** @type {{ ing: typeof ingredients[number], id: number | null, marked: number }[]} */
  const rows = ingredients.map((ing) => ({ ing, id: null, marked: 0 }));
  const take = (/** @type {typeof rows[number]} */ row, /** @type {typeof old[number] | undefined} */ from) => {
    if (!from) return;
    from.free = false;
    row.id = from.id;
  };

  for (const sameAmount of [true, false]) {
    for (const row of rows) {
      if (row.id !== null) continue;
      const same = old.find((o) => o.free && o.key === shoppingNameKey(row.ing.name) && (!sameAmount || o.quantity === row.ing.quantity));
      take(row, same);
      if (same) row.marked = same.on_shopping_list;
    }
  }
  rows.forEach((/** @type {typeof rows[number]} */ row, /** @type {number} */ i) => {
    if (row.id === null && old[i]?.free) take(row, old[i]);
  });

  const remove = db.get().prepare('DELETE FROM meal_ingredients WHERE id = ?');
  for (const row of old) if (row.free) remove.run(row.id);
  const update = db.get().prepare('UPDATE meal_ingredients SET name = ?, quantity = ?, category = ?, on_shopping_list = ?, position = ? WHERE id = ?');
  const insert = db.get().prepare('INSERT INTO meal_ingredients (meal_id, name, quantity, category, on_shopping_list, position) VALUES (?, ?, ?, ?, ?, ?)');
  rows.forEach(({ ing, id, marked }, position) => {
    if (id !== null) update.run(ing.name, ing.quantity, ing.category, marked, position, id);
    else insert.run(mealId, ing.name, ing.quantity, ing.category, marked, position);
  });
}

function sanitizedIngredients(ingredients) {
  return ingredients
    .map((ing) => ({
      name: String(ing.name || '').trim().slice(0, MAX_TITLE),
      quantity: String(ing.quantity || '').trim().slice(0, MAX_SHORT) || null,
      category: String(ing.category || '').trim().slice(0, MAX_SHORT) || 'Sonstiges',
    }))
    .filter((ing) => ing.name);
}

function loadMealWithIngredients(id) {
  const meal = db.get().prepare(`
    SELECT m.*, u.display_name AS creator_name, u.avatar_color AS creator_color,
           mrt.end_date AS recurrence_end_date,
           mrt.cook_user_id AS recurrence_cook_user_id,
           mrt.start_time AS recurrence_start_time, mrt.duration_minutes AS recurrence_duration_minutes,${MEAL_COOK_COLUMNS_SQL}
    FROM meals m
    LEFT JOIN users u ON u.id = m.created_by
    ${MEAL_COOK_JOIN_SQL}
    LEFT JOIN meal_recurrence_templates mrt ON mrt.id = m.recurrence_template_id
    WHERE m.id = ?
  `).get(id);
  if (!meal) return null;
  const ingredients = db.get().prepare('SELECT * FROM meal_ingredients WHERE meal_id = ? ORDER BY position, id').all(id);
  return { ...meal, ingredients }; 
}

function deleteMealOccurrence(meal, actorId) {
  if (!meal) return;
  if (meal.recurrence_template_id) {
    const skipDay = db.get().prepare(`
      INSERT OR IGNORE INTO meal_recurrence_exceptions (template_id, date, created_by)
      VALUES (?, ?, ?)
    `);
    skipDay.run(meal.recurrence_template_id, meal.date, actorId);
    // The day the series had for it as well, or a moved meal comes back there (#4101).
    if (meal.recurrence_date) skipDay.run(meal.recurrence_template_id, meal.recurrence_date, actorId);
  }
  db.get().prepare('DELETE FROM meals WHERE id = ?').run(meal.id);
}

function createMealRecord({ date, meal_type, title, notes, recipe_url, recipe_id, cook_user_id = null, start_time = null, duration_minutes = null, ingredients = [] }, actorId) {
  const cleanIngredients = sanitizedIngredients(ingredients);
  const result = db.get().prepare(`
    INSERT INTO meals (date, meal_type, title, notes, recipe_url, recipe_id, cook_user_id, start_time, duration_minutes, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(date, meal_type, title, notes, recipe_url, recipe_id, cook_user_id, start_time, duration_minutes, actorId);
  insertMealIngredients(result.lastInsertRowid, cleanIngredients);
  return loadMealWithIngredients(result.lastInsertRowid);
}

/**
 * Pruefer fuer apply-plan mit skip_occupied: ist der Slot (date + meal_type)
 * belegt? Belegt heisst: eine gespeicherte Mahlzeit ODER ein Vorkommen einer
 * Wochenserie, das `materializeRecurringMeals` beim Aufschlagen der Woche
 * anlegen wuerde. Vorkommen existieren erst als Zeile, wenn jemand die Woche
 * geladen hat; ein Import in eine nie geoeffnete Woche saehe sonst einen leeren
 * Slot, den die Serie beim ersten Blick daneben fuellt. Fragt die Serien je
 * DISTINKTEM Datum ab, nie ueber einen Bereich zwischen den Zuweisungen - die
 * Daten kommen vom API-Aufrufer, min..max waere eine Tagesschleife nach seiner
 * Wahl.
 */
function slotOccupancyChecker() {
  const hasMeal = db.get().prepare('SELECT 1 FROM meals WHERE date = ? AND meal_type = ? LIMIT 1');
  const pendingByDate = new Map();
  return (date, mealType) => {
    if (hasMeal.get(date, mealType)) return true;
    if (!pendingByDate.has(date)) pendingByDate.set(date, pendingOccurrences(db.get(), date, date));
    return pendingByDate.get(date).some((occurrence) => occurrence.template.meal_type === mealType);
  };
}

/**
 * Has this series a meal on `day`, stored or still to be created (#4102)? A
 * pending one counts: the moved meal would take its place, and the meal of that
 * week would never appear.
 */
function seriesFillsDay(templateId, day) {
  return Boolean(db.get().prepare('SELECT 1 FROM meals WHERE recurrence_template_id = ? AND date = ?').get(templateId, day))
    || pendingOccurrences(db.get(), day, day).some(({ template }) => template.id === templateId);
}

function materializeRecurringMeals(from, to) {
  const pending = pendingOccurrences(db.get(), from, to);
  if (!pending.length) return;

  withTx(db.get(), () => {
    const templateIngredients = db.get().prepare(`
      SELECT name, quantity, category
      FROM meal_recurrence_ingredients
      WHERE template_id = ?
      ORDER BY id ASC
    `);
    // Der Koch der Serie geht mit (#1679): die Vorlage traegt ihn, und jede
    // Mahlzeit, die aus ihr entsteht, beginnt mit ihm. Ohne die Spalte hier
    // stuende er nur an dem einen Termin, an dem die Serie angelegt wurde.
    // NIE UNGEPRUEFT: was hier entsteht, ist eine NEUE Mahlzeit, und die
    // bekommt keinen Koch, den POST und PUT heute ablehnten - ein inzwischen
    // deaktiviertes Konto stuende sonst in jeder kuenftigen Woche neu im Plan.
    // `cookForNewOccurrence()` fragt dasselbe Praedikat wie die Schreibrouten;
    // die Vorlage selbst und die schon bestehenden Mahlzeiten bleiben unberuehrt.
    const insertMeal = db.get().prepare(`
      INSERT INTO meals (date, meal_type, title, notes, recipe_url, recipe_id, recurrence_template_id, recurrence_date, cook_user_id, start_time, duration_minutes, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const ingredientsByTemplate = new Map();
    const cookByTemplate = new Map();
    for (const { template, date } of pending) {
      if (!ingredientsByTemplate.has(template.id)) {
        ingredientsByTemplate.set(template.id, templateIngredients.all(template.id));
        cookByTemplate.set(template.id, cookForNewOccurrence(db.get(), template.cook_user_id));
      }
      const result = insertMeal.run(
        date,
        template.meal_type,
        template.title,
        template.notes,
        template.recipe_url,
        template.recipe_id,
        template.id,
        date,
        cookByTemplate.get(template.id),
        template.start_time,
        template.duration_minutes,
        template.created_by
      );
      insertMealIngredients(result.lastInsertRowid, ingredientsByTemplate.get(template.id));
    }
  });
}

// --------------------------------------------------------
// Routen - Mahlzeiten-Vorschläge (vor dynamischen Routen!)
// --------------------------------------------------------

/**
 * GET /api/v1/meals/suggestions
 * Autocomplete für Mahlzeit-Titel aus der Historie.
 * Query: ?q=<string>
 * Response: { data: [{ title, meal_type }] }
 */
router.get('/suggestions', validateRequest(), (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) return res.json({ data: [] });

  const rows = db.get().prepare(`
    SELECT DISTINCT title, meal_type
    FROM meals
    WHERE title LIKE ? COLLATE NOCASE
    ORDER BY title ASC
    LIMIT 10
  `).all(`${q}%`);

  res.json({ data: rows });
});

// --------------------------------------------------------
// Routen - Wochenübersicht
// --------------------------------------------------------

/**
 * GET /api/v1/meals
 * Alle Mahlzeiten einer Woche inkl. Zutaten.
 * Query: ?week=YYYY-MM-DD  (beliebiges Datum der gewünschten Woche; default: aktuelle Woche)
 * Response: { data: Meal[], weekStart: string, weekEnd: string }
 *
 * Meal: { id, date, meal_type, title, notes, created_by, cook_user_id, cook_name,
 *         cook_color, recurrence_cook_user_id, ingredients: Ingredient[] }
 * Ingredient: { id, meal_id, name, quantity, on_shopping_list }
 */
router.get('/', validateRequest(), (req, res) => {
  // Ein `week`, das kein Tag ist, weist seit #2810 das Schema ab. Die
  // Musterpruefung bleibt: der Wert geht in die Datumsrechnung von
  // weekStart() (Senke, nicht Route); ohne `week` gilt die aktuelle Woche.
  const refDate = req.query.week && DATE_RE.test(req.query.week)
    ? req.query.week
    : todayKey(db.get());

  const from = weekStart(refDate);
  const to   = weekEnd(refDate);

  materializeRecurringMeals(from, to);

  // recurrence_end_date kommt aus der Vorlage mit: die Oberfläche zeigt im
  // Bearbeiten-Dialog, bis wann die Serie läuft, und muss dafür nicht pro Karte
  // nachfragen. NULL heißt unbegrenzt.
  // recurrence_cook_user_id ebenso (#1679): der Koch der SERIE neben dem
  // dieser Mahlzeit. Der Dialog braucht beide, um beim Speichern der ganzen
  // Serie zu wissen, ob die Serie den gezeigten Koch schon hat. NULL heisst
  // "die Serie hat keinen Koch" oder "keine Serie" - `recurrence_template_id`
  // sagt, welches von beiden.
  const meals = db.get().prepare(`
    SELECT m.*, u.display_name AS creator_name, u.avatar_color AS creator_color,
           mrt.end_date AS recurrence_end_date,
         mrt.cook_user_id AS recurrence_cook_user_id,
           mrt.start_time AS recurrence_start_time, mrt.duration_minutes AS recurrence_duration_minutes,${MEAL_COOK_COLUMNS_SQL},
           -- Hat das verknuepfte Rezept ein Bild (#1059)? Der Planer stellt
           -- damit den Platzhalter ODER das Vorschaubild, ohne je Karte
           -- nachzufragen - und ohne einen Request, der fuer ein bildloses
           -- Rezept ohnehin nur ein 404 waere. Zwei Quellen, zwei Flags: das
           -- eigene Bild (Schritt 2) und das des Providers (Schritt 1). Die
           -- Bilddaten selbst gehen NIE mit, die holt der Browser je Route.
           r.provider_has_image AS recipe_has_image,
           -- Version des Providerbildes fuer ?v= (#2048, routes/recipes.js).
           r.provider_updated_at AS recipe_image_version,
           (r.image_data IS NOT NULL) AS recipe_has_own_image
    FROM meals m
    LEFT JOIN users u ON u.id = m.created_by
    ${MEAL_COOK_JOIN_SQL}
    LEFT JOIN meal_recurrence_templates mrt ON mrt.id = m.recurrence_template_id
    LEFT JOIN recipes r ON r.id = m.recipe_id
    WHERE m.date BETWEEN ? AND ?
    ORDER BY m.date ASC,
      CASE m.meal_type
        WHEN 'breakfast' THEN 0
        WHEN 'lunch'     THEN 1
        WHEN 'dinner'    THEN 2
        WHEN 'snack'     THEN 3
        ELSE 4
      END ASC
  `).all(from, to);

  // Zutaten für alle Mahlzeiten in einer Abfrage holen
  const mealIds = meals.map((m) => m.id);
  let ingredientMap = {};

  if (mealIds.length > 0) {
    const mealList = sqlInList(mealIds);
    const ingredients  = db.get().prepare(`
      SELECT * FROM meal_ingredients
      WHERE meal_id IN (${mealList.sql})
      ORDER BY position, id
    `).all(mealList.param);

    for (const ing of ingredients) {
      if (!ingredientMap[ing.meal_id]) ingredientMap[ing.meal_id] = [];
      ingredientMap[ing.meal_id].push(ing);
    }
  }

  // Aus einem Rezept geplante Mahlzeiten tragen nur dessen recipe_id, keine
  // eigenen meal_ingredients - die entstehen erst beim ersten Transfer
  // (siehe POST /:id/to-shopping-list). Ohne diesen Zähler bliebe der
  // Einkaufslisten-Button auf genau solchen Karten unsichtbar, obwohl die
  // Zutaten bekannt sind. Bewusst nur die ZAHL, keine virtuellen Zutaten:
  // Einträge ohne echte id würden das Zutaten-Formular brechen.
  const recipeCountMap = {};
  const fromRecipe = meals.filter((m) => m.recipe_id && !(ingredientMap[m.id]?.length));
  if (fromRecipe.length > 0) {
    const recipeIds = [...new Set(fromRecipe.map((m) => m.recipe_id))];
    const recipeList = sqlInList(recipeIds);
    const counts = db.get().prepare(`
      SELECT recipe_id, COUNT(*) AS c FROM recipe_ingredients
      WHERE recipe_id IN (${recipeList.sql})
      GROUP BY recipe_id
    `).all(recipeList.param);
    const byRecipe = Object.fromEntries(counts.map((r) => [r.recipe_id, r.c]));
    for (const m of fromRecipe) recipeCountMap[m.id] = byRecipe[m.recipe_id] ?? 0;
  }

  const reminderSet = new Set();
  const userId = req.authUserId || req.session?.userId;
  const showReminders = mealIds.length > 0
    && Boolean(userId)
    && !asksHouseholdAudience(req.query)
    && !deniedModules(req.sessionModuleAccess).has('calendar')
    && tokenAllows(req.authScopes, 'calendar', 'read');
  if (showReminders) {
    const mealList = sqlInList(mealIds);
    const reminderRows = db.get().prepare(`
      SELECT DISTINCT entity_id FROM reminders
      WHERE entity_type = 'meal'
        AND created_by = ?
        AND dismissed = 0
        AND entity_id IN (${mealList.sql})
    `).all(userId, mealList.param);
    for (const row of reminderRows) reminderSet.add(row.entity_id);
  }

  const result = meals.map((m) => ({
    ...m,
    ingredients: ingredientMap[m.id] || [],
    recipe_ingredient_count: recipeCountMap[m.id] ?? 0,
    has_reminder: reminderSet.has(m.id),
  }));

  res.json({ data: result, weekStart: from, weekEnd: to });
});

// --------------------------------------------------------
// CRUD - Mahlzeiten
// --------------------------------------------------------

/**
 * POST /api/v1/meals
 * Neue Mahlzeit anlegen.
 * Body: { date, meal_type, title, notes?, cook_user_id?, ingredients?: [{ name, quantity? }] }
 * `cook_user_id` ist ein Haushaltsmitglied oder null (#1679); mit
 * `repeat_weekly` traegt ihn auch die Serie.
 * Response: { data: Meal }
 */
router.post('/', validateRequest(), (req, res) => {
  const { ingredients = [] } = req.body;
  const vDate       = date(req.body.date, 'date', true);
  const vTitle      = str(req.body.title, 'title', { max: MAX_TITLE });
  const vNotes      = str(req.body.notes, 'notes', { max: MAX_TEXT, required: false });
  const vRecipeUrl  = str(req.body.recipe_url, 'recipe_url', { max: MAX_TEXT, required: false });
  const recipeId    = recipeIdOf(req.body.recipe_id);
  const vCook       = cookField(req.body.cook_user_id);
  const repeatWeekly = req.body.repeat_weekly === true;
  // Own time and duration (#2676): the form is the schema's; `""` is none.
  const startTime   = req.body.start_time || null;
  const duration    = req.body.duration_minutes ?? null;
  // Leeres/fehlendes repeat_until heißt „ohne Ende" - die Serie bleibt dann
  // unbegrenzt, wie vor #619, aber jetzt als bewusste Wahl statt als einziger Zustand.
  const vRepeatUntil = repeatWeekly
    ? date(req.body.repeat_until, 'repeat_until')
    : { value: null, error: null };
  // `meal_type` ist Pflicht und einer aus MEAL_TYPES: das prueft das Schema (#2810).
  const errors = collectErrors([vDate, vTitle, vNotes, vRecipeUrl, vCook, vRepeatUntil]);
  if (vRepeatUntil.value && vDate.value && vRepeatUntil.value < vDate.value) {
    errors.push('repeat_until must not be before date.');
  }
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

  // Das GEWAEHLTE Rezept fehlt (#1909): jemand hat es inzwischen geloescht,
  // oder der Abgleich mit einer Rezeptquelle hat es entfernt. Der Grund nennt
  // den Fall, den Satz sagt die Seite (`meals_selected_recipe_not_found`).
  if (recipeId !== null) {
    const recipeExists = db.get().prepare('SELECT id FROM recipes WHERE id = ?').get(recipeId);
    if (!recipeExists) return res.status(400).json({ error: 'Recipe not found.', code: 400, reason: 'meals_selected_recipe_not_found' });
  }

  // Kochen kann nur ein Haushaltsmitglied (#1679) - dieselbe Liste, die der
  // Dialog anbietet. Eine neue Mahlzeit hat noch keinen gespeicherten Stand.
  const cookError = cookRefusal(db.get(), vCook.value);
  if (cookError) return res.status(400).json({ error: cookError, code: 400 });

  const meal = withTx(db.get(), () => {
    const cleanIngredients = sanitizedIngredients(ingredients);
    let recurrenceTemplateId = null;

    if (repeatWeekly) {
      const template = db.get().prepare(`
        INSERT INTO meal_recurrence_templates
          (start_date, end_date, weekday, meal_type, title, notes, recipe_url, recipe_id, cook_user_id, start_time, duration_minutes, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        vDate.value,
        vRepeatUntil.value,
        mealWeekday(vDate.value),
        req.body.meal_type,
        vTitle.value,
        vNotes.value,
        vRecipeUrl.value,
        recipeId,
        vCook.value,
        startTime,
        duration,
        req.authUserId || req.session.userId
      );
      recurrenceTemplateId = template.lastInsertRowid;

      const insertTemplateIng = db.get().prepare(`
        INSERT INTO meal_recurrence_ingredients (template_id, name, quantity, category)
        VALUES (?, ?, ?, ?)
      `);
      for (const ing of cleanIngredients) {
        insertTemplateIng.run(recurrenceTemplateId, ing.name, ing.quantity, ing.category);
      }
    }

    const result = db.get().prepare(`
      INSERT INTO meals (date, meal_type, title, notes, recipe_url, recipe_id, recurrence_template_id, recurrence_date, cook_user_id, start_time, duration_minutes, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(vDate.value, req.body.meal_type, vTitle.value, vNotes.value, vRecipeUrl.value, recipeId, recurrenceTemplateId, recurrenceTemplateId ? vDate.value : null, vCook.value, startTime, duration, req.authUserId || req.session.userId);

    const mealId = result.lastInsertRowid;

    insertMealIngredients(mealId, cleanIngredients);

    return loadMealWithIngredients(mealId);
  });

  res.status(201).json({ data: meal });
});

/**
 * POST /api/v1/meals/apply-plan
 * Body: { assignments, replace_existing?, skip_occupied? }
 * Eine Zuweisung darf `cook_user_id` tragen (#1679): die Mahlzeit entsteht mit
 * diesem Koch.
 * Ohne Option additiv; replace_existing leert die genannten Slots zuerst;
 * skip_occupied legt nur in Slots an, die vor dem Aufruf leer waren
 * (Discussion #1380), und nennt die uebrigen in `skipped`.
 * Response: 201 { data: Meal[] } bzw. mit skip_occupied { data, skipped }
 */
router.post('/apply-plan', validateRequest(), (req, res) => {
  // Senke, nicht Route: die Schleife unten laeuft ueber `assignments`, also
  // bleibt die eigene Listenpruefung, auch wenn das Schema eine Nicht-Liste
  // und eine leere Liste schon abweist (`minItems: 1`).
  const assignments = Array.isArray(req.body.assignments) ? req.body.assignments : [];
  const replaceExisting = req.body.replace_existing === true;
  // skip_occupied ist streng ein Boolean: das prueft seit #2810 das Schema (ein
  // "true" als String liefe sonst still im additiven Modus und fuellte belegte
  // Slots doppelt).
  const skipOccupied = req.body.skip_occupied === true;
  if (replaceExisting && skipOccupied) {
    return res.status(400).json({ error: 'skip_occupied and replace_existing cannot be combined.', code: 400 });
  }
  if (!assignments.length) {
    return res.status(400).json({ error: 'At least one meal is required.', code: 400 });
  }

  const prepared = [];
  const recipeIds = new Set();
  const cookIds = new Set();
  for (const assignment of assignments) {
    const vDate = date(assignment.date, 'date', true);
    const vTitle = str(assignment.title, 'title', { max: MAX_TITLE });
    const vNotes = str(assignment.notes, 'notes', { max: MAX_TEXT, required: false });
    const vRecipeUrl = str(assignment.recipe_url, 'recipe_url', { max: MAX_TEXT, required: false });
    const recipeId = recipeIdOf(assignment.recipe_id);
    const vCook = cookField(assignment.cook_user_id);
    const errors = collectErrors([vDate, vTitle, vNotes, vRecipeUrl, vCook]);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });
    if (recipeId !== null) recipeIds.add(recipeId);
    if (vCook.value !== null) cookIds.add(vCook.value);
    prepared.push({
      date: vDate.value,
      meal_type: assignment.meal_type,
      title: vTitle.value,
      notes: vNotes.value,
      recipe_url: vRecipeUrl.value,
      recipe_id: recipeId,
      cook_user_id: vCook.value,
      start_time: assignment.start_time || null,
      duration_minutes: assignment.duration_minutes ?? null,
      ingredients: assignment.ingredients || [],
    });
  }

  for (const recipeId of recipeIds) {
    const recipeExists = db.get().prepare('SELECT id FROM recipes WHERE id = ?').get(recipeId);
    if (!recipeExists) return res.status(400).json({ error: 'Recipe not found.', code: 400, reason: 'meals_selected_recipe_not_found' });
  }

  // Jede Zuweisung legt eine NEUE Mahlzeit an, auch mit replace_existing: ein
  // gespeicherter Stand, der einen Koch gueltig hielte, gibt es hier nicht
  // (#1679). Ein Nicht-Mitglied in EINER Zuweisung weist den ganzen Aufruf ab,
  // wie ein unbekanntes Rezept - geschrieben ist bis hier nichts.
  for (const cookId of cookIds) {
    const cookError = cookRefusal(db.get(), cookId);
    if (cookError) return res.status(400).json({ error: cookError, code: 400 });
  }

  const skipped = [];
  const created = withTx(db.get(), () => {
    const actorId = req.authUserId || req.session.userId;
    if (skipOccupied) {
      // "Besetzt" zaehlt gegen den Stand VOR dem Aufruf: erst alle Slots
      // pruefen, dann schreiben. Mehrere Zuweisungen fuer denselben vorher
      // leeren Slot landen damit alle, wie im additiven Standardmodus.
      const isOccupied = slotOccupancyChecker();
      const occupied = new Map();
      const toCreate = prepared.filter((assignment, index) => {
        const slot = `${assignment.date}\u0000${assignment.meal_type}`;
        if (!occupied.has(slot)) occupied.set(slot, isOccupied(assignment.date, assignment.meal_type));
        if (!occupied.get(slot)) return true;
        skipped.push({ index, date: assignment.date, meal_type: assignment.meal_type, reason: 'occupied' });
        return false;
      });
      return toCreate.map((assignment) => createMealRecord(assignment, actorId));
    }
    if (replaceExisting) {
      const slots = [...new Set(prepared.map((assignment) => `${assignment.date}\u0000${assignment.meal_type}`))];
      const selectMeals = db.get().prepare('SELECT * FROM meals WHERE date = ? AND meal_type = ? ORDER BY id ASC');
      for (const slot of slots) {
        const [slotDate, slotType] = slot.split('\u0000');
        const existingMeals = selectMeals.all(slotDate, slotType);
        for (const meal of existingMeals) deleteMealOccurrence(meal, actorId);
      }
    }

    return prepared.map((assignment) => createMealRecord(assignment, actorId));
  });

  // `skipped` nur im neuen Modus: ohne die Option bleibt die Antwort, wie sie war.
  res.status(201).json(skipOccupied ? { data: created, skipped } : { data: created });
});

/**
 * Refreshes the recipe mirror of the accounts before a plan is read, so that a
 * recipe added since the hourly run arrives with its link. Runs for whoever
 * imports; a run already under way is waited for (syncOne()). A failure does
 * not stop the import, it only leaves entries without a link.
 * @param {{ id: number }[]} accounts
 * @returns {Promise<boolean>} whether every mirror is fresh
 */
async function refreshMirrors(accounts) {
  let fresh = true;
  for (const account of accounts) {
    try {
      const result = await syncOne(account.id);
      if (result === SKIPPED_FOR_RESTORE || result.failed) fresh = false;
    } catch (err) {
      log.warn(`Recipe refresh before the plan import failed for account ${account.id}:`, err instanceof Error ? err.message : err);
      fresh = false;
    }
  }
  return fresh;
}

/**
 * refreshMirrors(), waited for at most REFRESH_WAIT_MS. A longer refresh runs on
 * by itself; the import goes ahead with the recipes that are there.
 * @param {{ id: number }[]} accounts
 * @returns {Promise<boolean>}
 */
async function refreshMirrorsInTime(accounts) {
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  /** @type {Promise<boolean>} */
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(false), REFRESH_WAIT_MS); });
  try {
    return await Promise.race([refreshMirrors(accounts), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** @param {any} res */
function noMealieConnection(res) {
  return res.status(409).json({ error: 'No Mealie connection is active.', code: 409, reason: 'meals_import_no_connection' });
}

/**
 * POST /api/v1/meals/import-plan
 * Body: { from, to } - both ends included, at most MAX_IMPORT_DAYS days
 * Reads the Mealie plan of the range and fills the slots that are empty (#1411).
 * Response: 201 { data: Meal[], skipped: { occupied, unsupported, hidden, weekly, empty }, unlinked, refreshed }
 */
router.post('/import-plan', validateRequest(), async (/** @type {any} */ req, /** @type {any} */ res) => {
  const vFrom = date(req.body.from, 'from', true);
  const vTo = date(req.body.to, 'to', true);
  const errors = collectErrors([vFrom, vTo]);
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });
  const range = { from: String(vFrom.value), to: String(vTo.value) };
  if (range.to < range.from || range.to > addDays(range.from, MAX_IMPORT_DAYS - 1)) {
    return res.status(400).json({ error: `The range must be 1 to ${MAX_IMPORT_DAYS} days.`, code: 400 });
  }
  const known = planAccounts(db.get());
  if (!known.length) return noMealieConnection(res);
  const actorId = req.authUserId || req.session.userId;
  const refreshed = await refreshMirrorsInTime(known);

  // As a job: a restore waits for it instead of being written into. Every plan is
  // read before the first meal is written, so a refusal leaves nothing behind.
  const outcome = await runDbJob(async (database) => {
    // Read again: the refresh takes a while, and a connection switched off, removed
    // or changed meanwhile must not be asked with its old address and token.
    const accounts = planAccounts(database);
    if (!accounts.length) return { disconnected: true };
    /** @type {{ account: { id: number }, entries: import('../services/meal-plan-import.ts').PlanEntry[] }[]} */
    const plans = [];
    try {
      for (const account of accounts) {
        plans.push({ account, entries: await getAdapter(account).listMealPlan(range.from, range.to) });
      }
    } catch (err) {
      log.warn('Reading the meal plan from Mealie failed:', err instanceof Error ? err.message : err);
      return { failure: classifyProviderFailure(err) ?? {} };
    }
    return withTx(database, () => {
      const skipped = { occupied: 0, unsupported: 0, hidden: 0, weekly: 0, empty: 0 };
      const planned = [];
      for (const { account, entries } of plans) {
        const plan = planAssignments(database, account.id, entries, range);
        skipped.unsupported += plan.skipped.unsupported;
        skipped.hidden += plan.skipped.hidden;
        skipped.weekly += plan.skipped.weekly;
        skipped.empty += plan.skipped.empty;
        planned.push(...plan.assignments);
      }
      // Against the state before the import, like apply-plan: two entries for a
      // slot that was empty both arrive.
      const isOccupied = slotOccupancyChecker();
      const free = planned.filter((assignment) => !isOccupied(assignment.date, assignment.meal_type));
      skipped.occupied = planned.length - free.length;
      const data = free.map((/** @type {any} */ assignment) => createMealRecord(assignment, actorId));
      return { data, skipped, unlinked: free.filter((assignment) => assignment.unlinked).length, refreshed };
    });
  });

  if (outcome === SKIPPED_FOR_RESTORE) return res.status(503).json({ error: 'A restore is running.', code: 503, reason: 'restore_in_progress' });
  if ('disconnected' in outcome) return noMealieConnection(res);
  if ('failure' in outcome) {
    return res.status(502).json({ error: 'Mealie refused the request or could not be reached.', code: 502, ...outcome.failure });
  }
  res.status(201).json(outcome);
});

/**
 * PUT /api/v1/meals/:id
 * Mahlzeit bearbeiten (Titel, Notizen, Datum, Typ, Koch).
 * Body: { date?, meal_type?, title?, notes?, cook_user_id? }
 * `cook_user_id` (#1679): fehlt das Feld, bleibt der Koch, wie er ist; `null`
 * nimmt ihn heraus. Ohne `scope` aendert es nur diese Mahlzeit, mit
 * `?scope=series` die Vorlage und alle Mahlzeiten der Serie.
 * Response: { data: Meal }
 */
router.put('/:id', validateRequest(), (req, res) => {
  const id   = pathId(req);
  const meal = db.get().prepare('SELECT * FROM meals WHERE id = ?').get(id);
  if (!meal) return res.status(404).json({ error: 'Meal not found.', code: 404 });

  // `meal_type` (einer aus MEAL_TYPES, nie `null`) und die Form von
  // `recipe_id` prueft seit #2810 das Schema; hier bleiben Kalender, Laengen
  // nach dem Trimmen und der Koch.
  const checks = [];
  if (req.body.date       !== undefined) checks.push(date(req.body.date, 'date'));
  if (req.body.title     !== undefined) checks.push(str(req.body.title, 'title', { max: MAX_TITLE, required: false }));
  if (req.body.notes      !== undefined) checks.push(str(req.body.notes, 'notes', { max: MAX_TEXT, required: false }));
  if (req.body.recipe_url !== undefined) checks.push(str(req.body.recipe_url, 'recipe_url', { max: MAX_TEXT, required: false }));
  const vCook = cookField(req.body.cook_user_id);
  checks.push(vCook);
  const errors = collectErrors(checks);
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

  if (req.body.recipe_id !== undefined && req.body.recipe_id !== null && req.body.recipe_id !== '') {
    const recipeExists = db.get().prepare('SELECT id FROM recipes WHERE id = ?').get(req.body.recipe_id);
    if (!recipeExists) return res.status(400).json({ error: 'Recipe not found.', code: 400, reason: 'meals_selected_recipe_not_found' });
  }

  // scope=series schreibt die inhaltlichen Felder (nicht das Datum) auf das Template
  // und auf alle bereits materialisierten Instanzen zurück; Zutaten werden – falls
  // mitgeschickt – überall vollständig ersetzt.
  if (req.query.scope === 'series' && meal.recurrence_template_id) {
    const templateId = meal.recurrence_template_id;
    const tpl = db.get().prepare('SELECT * FROM meal_recurrence_templates WHERE id = ?').get(templateId);

    const nMealType  = req.body.meal_type  !== undefined ? req.body.meal_type                 : tpl.meal_type;
    const nTitle     = req.body.title      !== undefined ? (req.body.title?.trim() || tpl.title) : tpl.title;
    const nNotes     = req.body.notes      !== undefined ? (req.body.notes      || null)       : tpl.notes;
    const nRecipeUrl = req.body.recipe_url !== undefined ? (req.body.recipe_url || null)       : tpl.recipe_url;
    const nRecipeId  = req.body.recipe_id  !== undefined ? (req.body.recipe_id  || null)       : tpl.recipe_id;

    // Own time and duration (#2676), like the cook below: sent, they reach the
    // series and every meal; left out, each meal keeps its own.
    const timeSets = [
      ['start_time', req.body.start_time === undefined ? undefined : (req.body.start_time || null)],
      ['duration_minutes', req.body.duration_minutes],
    ].filter(([, value]) => value !== undefined);

    // DER KOCH DER SERIE (#1679). Mitgeschickt, gilt er fuer die Vorlage und
    // fuer jede Mahlzeit der Serie; fehlt das Feld, bleibt er UEBERALL, wie
    // er ist - auch an den Mahlzeiten, die einzeln einen anderen bekommen
    // haben. Die Inhaltsfelder darueber fallen ohne Angabe auf die Vorlage
    // zurueck; fuer den Koch waere das ein stilles Ueberschreiben jeder
    // einzeln getroffenen Wahl bei einer blossen Titelaenderung.
    // GESPEICHERT IST HIER DER KOCH DER VORLAGE, NICHT DER DIESER MAHLZEIT.
    // Der Aufruf schreibt auf die Vorlage und auf JEDE Mahlzeit der Serie;
    // "schon gespeichert" gilt deshalb nur fuer den Datensatz, der die Serie
    // ist. Ein Nicht-Mitglied, das allein an dieser einen Mahlzeit steht,
    // waere fuer die Vorlage und alle anderen Mahlzeiten eine NEUE Wahl - und
    // kaeme ueber die Vorlage in jede kuenftige Woche. Die Mahlzeit selbst
    // bleibt mit ihm speicherbar: ohne `scope`, und im Serien-Umfang, solange
    // der Koch nicht mitgeschickt wird (der Dialog schickt ihn zur Serie nur,
    // wenn ihn jemand dort gewaehlt hat - public/pages/meals.js,
    // `wireCookPicker()`).
    if (vCook.given) {
      const cookError = cookRefusal(db.get(), vCook.value, [tpl.cook_user_id]);
      if (cookError) return res.status(400).json({ error: cookError, code: 400 });
    }

    // repeat_until: leerer String heißt ausdrücklich „ohne Ende", ein fehlendes
    // Feld lässt die bestehende Grenze stehen.
    let nEndDate = tpl.end_date;
    if (req.body.repeat_until !== undefined) {
      const vRepeatUntil = date(req.body.repeat_until, 'repeat_until');
      if (vRepeatUntil.error) return res.status(400).json({ error: vRepeatUntil.error, code: 400 });
      if (vRepeatUntil.value && vRepeatUntil.value < tpl.start_date) {
        return res.status(400).json({ error: 'repeat_until must not be before the start of the series.', code: 400 });
      }
      nEndDate = vRepeatUntil.value;
    }

    withTx(db.get(), () => {
      db.get().prepare(`
        UPDATE meal_recurrence_templates
        SET meal_type = ?, title = ?, notes = ?, recipe_url = ?, recipe_id = ?, end_date = ?
        WHERE id = ?
      `).run(nMealType, nTitle, nNotes, nRecipeUrl, nRecipeId, nEndDate, templateId);

      // Ein neu gesetztes (oder vorgezogenes) Ende muss die bereits
      // materialisierten Instanzen dahinter mitnehmen - sonst bliebe die Serie
      // sichtbar über ihr eigenes Ende hinaus bestehen.
      // Only an earlier end: a meal moved behind the end stays when the end
      // stays or moves to a later day (#4101).
      if (nEndDate && (!tpl.end_date || nEndDate < tpl.end_date)) cutSeriesAfter(db.get(), templateId, nEndDate);

      db.get().prepare(`
        UPDATE meals
        SET meal_type = ?, title = ?, notes = ?, recipe_url = ?, recipe_id = ?
        WHERE recurrence_template_id = ?
      `).run(nMealType, nTitle, nNotes, nRecipeUrl, nRecipeId, templateId);

      for (const [column, value] of timeSets) {
        // `column` is one of the two literals above, never request text.
        db.get().prepare(`UPDATE meal_recurrence_templates SET ${column} = ? WHERE id = ?`).run(value, templateId);
        db.get().prepare(`UPDATE meals SET ${column} = ? WHERE recurrence_template_id = ?`).run(value, templateId);
      }

      if (vCook.given) {
        db.get().prepare('UPDATE meal_recurrence_templates SET cook_user_id = ? WHERE id = ?')
          .run(vCook.value, templateId);
        db.get().prepare('UPDATE meals SET cook_user_id = ? WHERE recurrence_template_id = ?')
          .run(vCook.value, templateId);
      }

      // Senke, nicht Route: sanitizedIngredients() laeuft ueber die Liste, also
      // bleibt die eigene Listenpruefung neben dem Schema (`type: array`).
      if (Array.isArray(req.body.ingredients)) {
        const cleanIngredients = sanitizedIngredients(req.body.ingredients);

        db.get().prepare('DELETE FROM meal_recurrence_ingredients WHERE template_id = ?').run(templateId);
        const insertTemplateIng = db.get().prepare(`
          INSERT INTO meal_recurrence_ingredients (template_id, name, quantity, category)
          VALUES (?, ?, ?, ?)
        `);
        for (const ing of cleanIngredients) {
          insertTemplateIng.run(templateId, ing.name, ing.quantity, ing.category);
        }

        const instances = db.get().prepare('SELECT id FROM meals WHERE recurrence_template_id = ?').all(templateId);
        for (const inst of instances) replaceMealIngredients(inst.id, cleanIngredients);
      }
    });

    return res.json({ data: loadMealWithIngredients(id) });
  }

  // Nur diese Mahlzeit: neu waehlbar ist ein Haushaltsmitglied, der schon
  // gespeicherte Koch bleibt gueltig (#1679). Die Serie bleibt unberuehrt.
  if (vCook.given) {
    const cookError = cookRefusal(db.get(), vCook.value, [meal.cook_user_id]);
    if (cookError) return res.status(400).json({ error: cookError, code: 400 });
  }

  if (meal.recurrence_template_id && req.body.date !== undefined && req.body.date !== meal.date) {
    // One meal per series and day (migration 64). Before the exception is written:
    // a refused move must not skip the day the meal stays on.
    if (seriesFillsDay(meal.recurrence_template_id, req.body.date)) {
      return res.status(409).json({ error: 'The series already has a meal on this day.', code: 409, reason: 'meals_series_day_taken' });
    }
    db.get().prepare(`
      INSERT OR IGNORE INTO meal_recurrence_exceptions (template_id, date, created_by)
      VALUES (?, ?, ?)
    `).run(meal.recurrence_template_id, meal.recurrence_date ?? meal.date, req.authUserId || req.session.userId);
  }

  withTx(db.get(), () => {
    db.get().prepare(`
      UPDATE meals
      SET date       = COALESCE(?, date),
          meal_type  = COALESCE(?, meal_type),
          title      = COALESCE(?, title),
          notes      = ?,
          recipe_url = ?,
          recipe_id  = ?,
          cook_user_id = ?,
          start_time = ?,
          duration_minutes = ?
      WHERE id = ?
    `).run(
      req.body.date      ?? null,
      req.body.meal_type ?? null,
      req.body.title?.trim() ?? null,
      req.body.notes       !== undefined ? (req.body.notes || null)       : meal.notes,
      req.body.recipe_url  !== undefined ? (req.body.recipe_url || null)  : meal.recipe_url,
      req.body.recipe_id   !== undefined ? (req.body.recipe_id || null)   : meal.recipe_id,
      vCook.given ? vCook.value : meal.cook_user_id,
      req.body.start_time       !== undefined ? (req.body.start_time || null) : meal.start_time,
      req.body.duration_minutes !== undefined ? req.body.duration_minutes     : meal.duration_minutes,
      id
    );
    if (req.body.date) moveMealReminders(db.get(), id, meal.date, req.body.date);
  });

  res.json({ data: loadMealWithIngredients(id) });
});

/**
 * DELETE /api/v1/meals/:id
 * Mahlzeit löschen (Zutaten werden per CASCADE mitgelöscht).
 * Response: 204 No Content
 */
router.delete('/:id', validateRequest(), (req, res) => {
  const id     = pathId(req);
  const meal   = db.get().prepare('SELECT * FROM meals WHERE id = ?').get(id);
  if (!meal) return res.status(404).json({ error: 'Meal not found.', code: 404 });

  // scope=series entfernt die gesamte Serie: alle materialisierten Instanzen plus
  // das Template (CASCADE räumt Template-Zutaten und Ausnahmen ab). Da
  // meals.recurrence_template_id ON DELETE SET NULL ist, müssen die Instanzen vor
  // dem Template explizit gelöscht werden, sonst blieben sie als Einzel-Mahlzeiten zurück.
  if (req.query.scope === 'series' && meal.recurrence_template_id) {
    const templateId = meal.recurrence_template_id;
    withTx(db.get(), () => {
      db.get().prepare('DELETE FROM meals WHERE recurrence_template_id = ?').run(templateId);
      db.get().prepare('DELETE FROM meal_recurrence_templates WHERE id = ?').run(templateId);
    });
    return res.status(204).end();
  }

  // scope=future beendet die Serie an dieser Stelle: das Template bekommt ein
  // Ende vor diesem Termin, alle Instanzen ab hier verschwinden. Das ist der
  // Ausweg für eine Serie, deren erster Termin längst gelöscht wurde - ohne ihn
  // blieb nur das Löschen jedes einzelnen Vorkommens, während die Woche danach
  // schon wieder ein neues erzeugte (#619).
  if (req.query.scope === 'future' && meal.recurrence_template_id) {
    const templateId = meal.recurrence_template_id;
    const tpl = db.get().prepare('SELECT start_date, end_date FROM meal_recurrence_templates WHERE id = ?').get(templateId);
    const newEnd = addDays(meal.date, -1);

    withTx(db.get(), () => {
      cutSeriesAfter(db.get(), templateId, newEnd);

      // Endet die Serie vor ihrem eigenen Beginn, bleibt kein Termin übrig -
      // dann ist die Vorlage selbst überflüssig (CASCADE räumt Zutaten und
      // Ausnahmen ab).
      if (!tpl || newEnd < tpl.start_date) {
        db.get().prepare('DELETE FROM meal_recurrence_templates WHERE id = ?').run(templateId);
      } else if (!tpl.end_date || newEnd < tpl.end_date) {
        // A meal moved behind the end never makes the series longer (#4101).
        db.get().prepare('UPDATE meal_recurrence_templates SET end_date = ? WHERE id = ?')
          .run(newEnd, templateId);
      }
    });
    return res.status(204).end();
  }

  deleteMealOccurrence(meal, req.authUserId || req.session.userId);
  const result = { changes: 1 };
  if (result.changes === 0)
    return res.status(404).json({ error: 'Meal not found.', code: 404 });
  res.status(204).end();
});

// --------------------------------------------------------
// CRUD - Zutaten
// --------------------------------------------------------

/**
 * POST /api/v1/meals/:id/ingredients
 * Zutat zur Mahlzeit hinzufügen.
 * Body: { name, quantity? }
 * Response: { data: Ingredient }
 */
router.post('/:id/ingredients', validateRequest(), (req, res) => {
  const mealId = pathId(req);
  const meal   = db.get().prepare('SELECT id FROM meals WHERE id = ?').get(mealId);
  if (!meal) return res.status(404).json({ error: 'Meal not found.', code: 404 });

  const { name, quantity = null, category = 'Sonstiges' } = req.body;
  if (!name || !name.trim())
    return res.status(400).json({ error: 'name is required.', code: 400 });

  const result = db.get().prepare(`
    INSERT INTO meal_ingredients (meal_id, name, quantity, category, position)
    VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position) + 1, 0) FROM meal_ingredients WHERE meal_id = ?))
  `).run(mealId, name.trim(), quantity?.trim() || null, String(category || '').trim() || 'Sonstiges', mealId);

  const ing = db.get().prepare(
    'SELECT * FROM meal_ingredients WHERE id = ?'
  ).get(result.lastInsertRowid);

  res.status(201).json({ data: ing });
});

/**
 * PATCH /api/v1/meals/ingredients/:ingId
 * Zutat bearbeiten (Name, Menge, on_shopping_list-Flag).
 * Body: { name?, quantity?, on_shopping_list? }
 * Response: { data: Ingredient }
 */
router.patch('/ingredients/:ingId', validateRequest(), (req, res) => {
  const ingId = pathId(req, 'ingId');
  const ing   = db.get().prepare('SELECT * FROM meal_ingredients WHERE id = ?').get(ingId);
  if (!ing) return res.status(404).json({ error: 'Ingredient not found.', code: 404 });

  const { name, quantity, on_shopping_list, category } = req.body;

  db.get().prepare(`
    UPDATE meal_ingredients
    SET name             = COALESCE(?, name),
        quantity         = ?,
        category         = COALESCE(?, category),
        on_shopping_list = COALESCE(?, on_shopping_list)
    WHERE id = ?
  `).run(
    name?.trim() ?? null,
    quantity !== undefined ? (quantity?.trim() || null) : ing.quantity,
    category !== undefined ? (String(category || '').trim() || 'Sonstiges') : null,
    on_shopping_list !== undefined ? (on_shopping_list ? 1 : 0) : null,
    ingId
  );

  const updated = db.get().prepare(
    'SELECT * FROM meal_ingredients WHERE id = ?'
  ).get(ingId);

  res.json({ data: updated });
});

/**
 * DELETE /api/v1/meals/ingredients/:ingId
 * Zutat löschen.
 * Response: 204 No Content
 */
router.delete('/ingredients/:ingId', validateRequest(), (req, res) => {
  const ingId  = pathId(req, 'ingId');
  const result = db.get().prepare('DELETE FROM meal_ingredients WHERE id = ?').run(ingId);
  if (result.changes === 0)
    return res.status(404).json({ error: 'Ingredient not found.', code: 404 });
  res.status(204).end();
});

// --------------------------------------------------------
// Integration: Zutaten → Einkaufsliste (Phase 2, Schritt 12)
// --------------------------------------------------------

/**
 * WER IN DEN EINKAUF SCHREIBT, BRAUCHT DAS EINKAUFS-RECHT (#1290).
 *
 * Die beiden Riegel in server/index.js urteilen am ERSTEN PFADSEGMENT
 * (`moduleForPath`): diese Aufrufe laufen unter `/meals` und werden deshalb
 * als `meals` gemessen - angelegt werden aber `shopping_items`. Ein
 * Mitglied mit `meals: write` und `shopping: none` fuellte so eine Liste,
 * die es nicht einmal oeffnen darf, und ein Token mit `meals:write` ohne
 * jeden Einkaufs-Scope genauso. Die Zuordnung am Pfad ist dafuer die
 * falsche Frage: was ein Aufruf SCHREIBT, weiss nur die Route selbst.
 * `mayWriteModule()` prueft beide Achsen (Mitgliedsrecht und Token-Scope)
 * in einem Aufruf.
 *
 * VOR DEN 404ern, nicht danach: sonst verriete die Antwort einem
 * Gesperrten noch, welche Mahlzeit und welche Liste es gibt. Und vor
 * validateRequest() (#2810): das Recht haengt an keiner Zeile, ein
 * Gesperrter bekommt seine 403 auch fuer eine kaputte Anfrage.
 * @param {any} req
 * @param {any} res
 * @param {() => void} next
 */
function requireShoppingWrite(req, res, next) {
  if (!mayWriteModule(req, 'shopping')) {
    return res.status(403).json({ error: 'Write access to the shopping list is required.', code: 403, reason: 'cross_module_access' });
  }
  return next();
}

/**
 * Prepare open ingredients of a meal or range, leaving out names marked as
 * usually at home (#3792) without marking them transferred or materializing
 * recipe meals whose ingredients are all usual.
 * @param {any} range
 */
function prepareMealHandover(range) {
  const usual = usualIngredientKeys(db.get());
  const whole = mealPlanSource(db.get(), range, { materialize: false });
  const dryRun = leaveOut(whole, [], { usual });
  const usualSkipped = namesLeftOut(whole.ingredients, dryRun.ingredients);
  if (!dryRun.ingredients.length) return { rows: [], usualSkipped };
  materializeRecipeIngredients(db.get(), [...new Set(dryRun.ingredients.map((i) => i.meal_id))]);
  const { rows } = leaveOut(mealPlanSource(db.get(), range, { materialize: false }), [], { usual });
  return { rows, usualSkipped };
}

/**
 * POST /api/v1/meals/:id/to-shopping-list
 * Alle noch nicht übertragenen Zutaten einer Mahlzeit auf eine Einkaufsliste übernehmen.
 * Body: { listId: number, category?: string }
 * Response: { data: { transferred, updated, updated_items: {id, before, after}[], skipped, added_ids: number[], ingredient_ids: number[] } }
 *
 * Seit R23 (D2) unter der EINEN Regel der Kueche (services/kitchen-handover.js):
 * was unabgehakt unter demselben Namen auf der Liste steht, wird uebersprungen
 * und als `skipped` gezaehlt, statt ein zweites Mal zu entstehen.
 *
 * `added_ids` trägt das Undo im Client (Audit 2026-07-30, P1-B). Zurückgenommen
 * wird über `POST /shopping/items/undo-transfer` und nicht durch einfaches
 * Löschen der Artikel: dieser Pfad setzt zusätzlich `on_shopping_list` auf den
 * Zutaten. Wer nur die Einkaufsartikel entfernt, lässt die Mahlzeit für immer als
 * „schon übertragen" zurück - die Zutaten wären dann weder auf der Liste noch
 * erneut übertragbar.
 */
router.post('/:id/to-shopping-list', requireShoppingWrite, validateRequest(), (req, res) => {
  // Das Einkaufs-Recht prueft requireShoppingWrite() vor diesem Handler.
  const mealId = pathId(req);
  const meal   = db.get().prepare('SELECT id, recipe_id FROM meals WHERE id = ?').get(mealId);
  if (!meal) return res.status(404).json({ error: 'Meal not found.', code: 404 });

  // `listId` ist Pflicht, eine ganze Zahl ab 1: das prueft das Schema (#2810).
  const { listId } = req.body;

  const list = db.get().prepare('SELECT id FROM shopping_lists WHERE id = ?').get(listId);
  if (!list) return res.status(404).json({ error: 'Shopping list not found.', code: 404 });

  // Rezept-Mahlzeiten bekommen beim ersten Transfer ihre Rezeptzutaten als
  // echte meal_ingredients (materializeRecipeIngredients, dort begruendet) -
  // seit R23 derselbe Weg wie im Wochen- und im Listenimport. Passt das
  // Rueckgaengig nicht in eine Anfrage, 400 vor dem Schreiben (#2810, Folge 5b).
  const usualBefore = usualIngredientKeys(db.get());
  const counted = leaveOut(mealPlanSource(db.get(), /** @type {any} */ ({ mealId }), { materialize: false }), [], { usual: usualBefore });
  if (handoverTooLarge(counted.ingredients.length)) {
    return res.status(400).json(handoverTooLargeAnswer());
  }
  const result = withTx(db.get(), () => {
    const { rows, usualSkipped } = prepareMealHandover({ mealId });
    if (!rows.length) {
      return usualSkipped ? { added_ids: [], updated: 0, updated_items: [], skipped: 0, ingredient_ids: [], usual_skipped: usualSkipped } : null;
    }
    return { ...handOverToShoppingList(db.get(), listId, rows, { addAmounts: true }), ...(usualSkipped ? { usual_skipped: usualSkipped } : {}) };
  });

  if (!result) return res.json({ data: { transferred: 0, updated: 0, updated_items: [], skipped: 0, added_ids: [], ingredient_ids: [] } });

  res.json({ data: { transferred: result.added_ids.length, ...result } });
});

/**
 * POST /api/v1/meals/week-to-shopping-list
 * Alle noch nicht übertragenen Zutaten einer ganzen Woche auf eine Einkaufsliste übernehmen.
 * Body: { listId, week: YYYY-MM-DD, category? }
 * Response: { data: { transferred, updated, updated_items: {id, before, after}[], skipped, added_ids: number[], ingredient_ids: number[] } }
 *
 * Seit R23 (D2) mit den Rezept-Mahlzeiten der Woche (ihre Zutaten werden wie
 * beim Einzel-Transfer materialisiert) und unter der Dublettenregel der Kueche.
 *
 * `added_ids` wie beim Einzel-Transfer. Diese Route hat derzeit keinen Aufrufer in
 * der Oberfläche; die IDs stehen trotzdem in der Antwort, damit ein künftiger
 * Aufrufer nicht als einziger Erzeuger-Pfad ohne Rücknahme dasteht.
 */
router.post('/week-to-shopping-list', requireShoppingWrite, validateRequest(), (req, res) => {
  // Das Einkaufs-Recht prueft requireShoppingWrite() vor diesem Handler.
  // `listId` prueft das Schema (#2810). `week` behaelt seine Musterpruefung:
  // der Wert geht in die Datumsrechnung von weekStart() (Senke, nicht Route).
  const { listId, week } = req.body;

  if (!week || !DATE_RE.test(week))
    return res.status(400).json({ error: 'A valid date (YYYY-MM-DD) is required.', code: 400 });

  const list = db.get().prepare('SELECT id FROM shopping_lists WHERE id = ?').get(listId);
  if (!list) return res.status(404).json({ error: 'Shopping list not found.', code: 404 });

  const from = weekStart(week);
  const to   = weekEnd(week);

  // Wie beim Einzel-Transfer: das Rueckgaengig muss in eine Anfrage passen (#2810, Folge 5b).
  const usualBefore = usualIngredientKeys(db.get());
  const counted = leaveOut(mealPlanSource(db.get(), { from, to }, { materialize: false }), [], { usual: usualBefore });
  if (handoverTooLarge(counted.ingredients.length)) {
    return res.status(400).json(handoverTooLargeAnswer());
  }
  const result = withTx(db.get(), () => {
    const { rows, usualSkipped } = prepareMealHandover({ from, to });
    if (!rows.length) {
      return usualSkipped ? { added_ids: [], updated: 0, updated_items: [], skipped: 0, ingredient_ids: [], usual_skipped: usualSkipped } : null;
    }
    return { ...handOverToShoppingList(db.get(), listId, rows, { addAmounts: true }), ...(usualSkipped ? { usual_skipped: usualSkipped } : {}) };
  });

  if (!result) return res.json({ data: { transferred: 0, updated: 0, updated_items: [], skipped: 0, added_ids: [], ingredient_ids: [] } });

  res.json({ data: { transferred: result.added_ids.length, ...result } });
});

export default router;
