/**
 * Modul: Gesundheit (Health) - Naehrwerte: Tagesziel und erfasste Mahlzeiten
 * Zweck: REST-API fuer das Tagesziel je Person (health_nutrition_targets),
 *        das Tagebuch (health_nutrition_entries) und die Tagesbilanz daraus.
 *
 * ENTGEGENGENOMMEN, NICHT GERECHNET (docs/DECISIONS.md Abschnitt 8). Was eine
 * Person ueber ihre eigene Mahlzeit angibt, sind ihre Daten; aus Zutaten
 * abgeleitete Naehrwerte bleiben abgelehnt (#714), weil die dazu noetige
 * Tabelle von Produkt-Fakten nur so lange etwas taugt, wie sie jemand pflegt.
 * Diese Routen nehmen deshalb acht Zahlen entgegen und rechnen nur zweierlei:
 * die Summe dessen, was schon dasteht, und "Portionen mal der abgetippte Wert
 * je Portion" eines Rezepts (#1327).
 *
 * Sichtbarkeit/Betreuung folgen dem Muster von prevention.js - `authorize/care.ts` ist
 * die einzige Stelle, an der die Klausel gebaut werden darf (#884). Der
 * Unterschied zu allen aelteren Bereichen ist das Vokabular: diese Tabelle
 * fuehrt `private` und `all`, den kanonischen Satz aus Abschnitt 5, und nicht
 * das Paar private/family der uebrigen Gesundheit.
 */

import express from 'express';
import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import * as v from '../../api/formats.ts';
import { todayKey } from '../../utils/timezone.js';
import { defaultVisibilityFor } from './visibility-defaults.js';
import {
  NUTRIENT_KEYS, nutritionTargetFor, nutritionSummaryFor,
} from '../../services/health-nutrition.js';
import {
  viewerId, pathId, applyUpdate, badRequest,
  resolveOwner, wallClockInput,
} from './helpers.js';
import { canWriteFor, careAwareClause, mayReadModule, OPEN_ALL, writableClause } from '../../authorize/index.ts';
import { MAX_NUTRIENT, RECIPE_NUTRITION_COLUMNS } from '../../services/health-fields.js';
import { validateRequest } from '../../api/validate-request.ts';

const router = express.Router();

// Ein Naehrwert ist eine Zahl von 0 bis MAX_NUTRIENT oder ausdruecklich NULL
// ("nicht angegeben"); das prueft das Schema vor jeder Route (#2810). Die
// Obergrenze ist gegen den verrutschten Dezimalpunkt gerichtet: 100000 kcal
// und 100000 g sind fuer eine EINZELNE Mahlzeit so weit jenseits, dass niemand
// sie versehentlich trifft.
//
// `null` und `0` bleiben zwei verschiedene Antworten, und das ist die ganze
// Pointe: wer die Zutat weglaesst, sagt "weiss ich nicht"; wer 0 eintraegt,
// sagt "keines". Deshalb ueberall `?? null` und nie `|| null`.

/** Darf `viewer` das Ziel von `ownerId` sehen? Eigenes plus jedes betreute. */
function mayReadTarget(viewer, ownerId) {
  return canWriteFor(db.get(), viewer, ownerId);
}

// --------------------------------------------------------
// Tagesziel (health_nutrition_targets) - sparse
// --------------------------------------------------------

/**
 * GET /nutrition/targets?user_id=
 * Response: { data: { user_id, target: {…}|null } }
 *
 * `target: null` heisst "kein Ziel gesetzt" und ist etwas anderes als ein Ziel,
 * in dem Nullen stehen. Die Oberflaeche zeigt im ersten Fall "kein Ziel", im
 * zweiten einen Fortschritt gegen 0 - beides ist eine Aussage, und sie sind
 * nicht dieselbe.
 */
router.get('/nutrition/targets', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  // `user_id` ist eine ganze Zahl ab 1 oder fehlt: das Schema (#2810).
  const ownerId = req.query.user_id ? parseInt(req.query.user_id, 10) : viewer;
  // Ein Ziel ist keine Zeile mit Sichtbarkeit - es gibt nichts zu oeffnen.
  // Deshalb die Betreuungsfrage statt einer Sichtbarkeits-Klausel: wer fuer
  // jemanden eintraegt, muss dessen Ziel kennen, alle anderen nicht.
  if (!mayReadTarget(viewer, ownerId)) {
    return res.status(403).json({ error: 'You cannot view this target.', code: 403 });
  }
  res.json({ data: { user_id: ownerId, target: nutritionTargetFor(db.get(), ownerId) } });
});

/**
 * PUT /nutrition/targets
 * Body: { user_id?, energy_kcal, …, fiber_g } (die acht Pflicht seit #2810)
 *
 * SPARSE WIE health_fasting_settings: sind alle acht Werte NULL, wird die Zeile
 * GELOESCHT statt mit Nullen geschrieben. So bleibt "keine Zeile" die einzige
 * Schreibweise fuer "kein Ziel" - dieselbe Regel, nach der eine
 * Sichtbarkeits-Voreinstellung 'private' gar nicht erst gespeichert wird.
 */
router.put('/nutrition/targets', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const b = req.body || {};
  const owner = resolveOwner(req, viewer);
  if (owner.error) return res.status(owner.status).json({ error: owner.error, code: owner.status });

  // Ein PUT ersetzt das ganze Ziel (RFC 9110): das Schema verlangt seit #2810
  // alle acht Werte, `null` heisst "nicht gesetzt". Bis v2.93 war ein nicht
  // genanntes Feld danach ebenfalls nicht gesetzt, und `{}` loeschte das Ziel
  // still. Das PATCH-Verhalten waere die andere Wahl - sie haette aber keine
  // Schreibweise fuer "dieses eine Ziel wieder loeschen" uebrig gelassen.
  const values = NUTRIENT_KEYS.map((key) => b[key] ?? null);
  const database = db.get();
  if (values.every((value) => value === null)) {
    database.prepare('DELETE FROM health_nutrition_targets WHERE user_id = ?').run(owner.ownerId);
    return res.json({ data: { user_id: owner.ownerId, target: null } });
  }

  database.prepare(`
    INSERT INTO health_nutrition_targets (user_id, ${NUTRIENT_KEYS.join(', ')})
    VALUES (?, ${NUTRIENT_KEYS.map(() => '?').join(', ')})
    ON CONFLICT(user_id) DO UPDATE SET
      ${NUTRIENT_KEYS.map((key) => `${key} = excluded.${key}`).join(', ')}
  `).run(owner.ownerId, ...values);

  res.json({ data: { user_id: owner.ownerId, target: nutritionTargetFor(database, owner.ownerId) } });
});

// --------------------------------------------------------
// Tagebuch (health_nutrition_entries)
// --------------------------------------------------------

// GET /nutrition/entries?user_id=&from=&to=&meal_type=
router.get('/nutrition/entries', validateRequest(), (req, res) => {
  const viewer   = viewerId(req);
  const personId = req.query.user_id ? parseInt(req.query.user_id, 10) : null;
  const clause   = careAwareClause('e', viewer, personId, OPEN_ALL);
  const params   = [...clause.params];
  let sql = `SELECT e.* FROM health_nutrition_entries e WHERE ${clause.sql}`;

  // Gefiltert wird auf den DATUMSTEIL von consumed_at: der Wert ist
  // Wanduhrzeit des Haushalts, und ein Tag ist ein Tag, keine 24 Stunden.
  if (req.query.from) { sql += ' AND substr(e.consumed_at, 1, 10) >= ?'; params.push(String(req.query.from)); }
  if (req.query.to)   { sql += ' AND substr(e.consumed_at, 1, 10) <= ?'; params.push(String(req.query.to)); }
  if (req.query.meal_type) { sql += ' AND e.meal_type = ?'; params.push(String(req.query.meal_type)); }
  if (req.query.source_recipe_id) { sql += ' AND e.source_recipe_id = ?'; params.push(parseInt(String(req.query.source_recipe_id), 10)); }

  sql += ' ORDER BY e.consumed_at DESC, e.id DESC';
  res.json({ data: db.get().prepare(sql).all(...params) });
});

// POST /nutrition/entries
router.post('/nutrition/entries', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const b = req.body || {};

  const title      = v.str(b.title, 'title', { max: v.MAX_TITLE });
  const consumedAt = v.datetime(b.consumed_at, 'consumed_at', true, wallClockInput());
  const note       = v.str(b.note, 'note', { max: v.MAX_TEXT, required: false });

  // meal_type aus MEAL_TYPES oder null, visibility `private`/`all` oder null,
  // die Naehrwerte: das Schema (#2810).
  const errors = v.collectErrors([title, consumedAt, note]);
  if (errors.length) return badRequest(res, errors);

  // Optionales user_id: eine betreuende Person traegt fuer die betreute ein (#584).
  const owner = resolveOwner(req, viewer);
  if (owner.error) return res.status(owner.status).json({ error: owner.error, code: owner.status });

  const result = db.get().prepare(`
    INSERT INTO health_nutrition_entries (
      user_id, consumed_at, meal_type, title, ${NUTRIENT_KEYS.join(', ')}, note, visibility, created_by
    ) VALUES (?, ?, ?, ?, ${NUTRIENT_KEYS.map(() => '?').join(', ')}, ?, ?, ?)
  `).run(
    owner.ownerId, consumedAt.value, b.meal_type ?? null, title.value,
    ...NUTRIENT_KEYS.map((key) => b[key] ?? null),
    note.value,
    // Fehlt das Feld, gilt die Wahl des EIGENTUEMERS (#958) - nicht die der
    // erfassenden Person: die Zeile gehoert ihm. defaultVisibilityFor()
    // liefert fuer diesen Bereich bereits 'all' statt 'family', weil die
    // Tabelle den kanonischen Satz fuehrt (siehe visibility-defaults.js).
    b.visibility || defaultVisibilityFor(db.get(), owner.ownerId, 'nutrition'),
    viewer,
  );

  const row = db.get().prepare('SELECT * FROM health_nutrition_entries WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json({ data: row });
});

/**
 * `portions` times a per-portion value; "not stated" stays not stated.
 * @param {number|null} value
 * @param {number} portions
 */
function portionsOf(value, portions) {
  // Gerundet auf vier Stellen: 3 * 0.1 soll nicht als 0.30000000000000004 dastehen.
  return value === null ? null : Math.round(value * portions * 10_000) / 10_000;
}

/**
 * Read access to the recipes for /nutrition/entries/from-recipe, before
 * validateRequest() (#2810): 403 for every body without the right.
 * @param {any} req
 * @param {any} res
 * @param {() => void} next
 */
function requireMealsRead(req, res, next) {
  if (!mayReadModule(req, 'meals')) {
    return res.status(403).json({ error: 'Read access to the recipes is required.', code: 403, reason: 'cross_module_access' });
  }
  return next();
}

/**
 * `portions` times each per-portion value of a recipe; "not stated" stays null.
 * Returns null if any product exceeds MAX_NUTRIENT.
 * @param {any} recipe
 * @param {number} portions
 * @returns {(number|null)[]|null}
 */
function recipeIntakeValues(recipe, portions) {
  const values = RECIPE_NUTRITION_COLUMNS.map((/** @type {string} */ column) => portionsOf(recipe[column], portions));
  // Dieselbe Obergrenze wie beim Eintippen: eine Zeile darueber liesse sich
  // nachher nicht mehr speichern.
  if (values.some((value) => value !== null && value > MAX_NUTRIENT)) return null;
  return values;
}

/**
 * Loads a recipe with its per-portion nutrition columns, or sends the matching
 * 404/400 refusal and returns null.
 * @param {any} database
 * @param {number} recipeId
 * @param {any} res
 */
function loadLoggableRecipe(database, recipeId, res) {
  const recipe = /** @type {any} */ (database.prepare(
    `SELECT id, title, servings, ${RECIPE_NUTRITION_COLUMNS.join(', ')} FROM recipes WHERE id = ?`,
  ).get(recipeId));
  if (!recipe) {
    res.status(404).json({ error: 'Recipe not found.', code: 404, reason: 'recipes_recipe_not_found' });
    return null;
  }
  // Ohne Portionenzahl sagt "eine Portion" nicht, wovon: der Haushalt wird
  // gefragt (Rezept bearbeiten), statt dass hier etwas angenommen wird.
  if (recipe.servings === null) {
    res.status(400).json({
      error: 'This recipe does not say how many portions it makes.',
      code: 400,
      reason: 'health_nutrition_recipe_no_servings',
    });
    return null;
  }
  return recipe;
}

/**
 * Inserts one intake entry copied from a recipe, recording source_recipe_id
 * for meal-plan read-back (#1328) and using the OWNER's default visibility.
 * @param {any} database
 * @param {{ ownerId: number, viewer: number, recipe: any, values: (number|null)[], consumedAt: string, mealType: string|null }} input
 */
function insertRecipeIntake(database, { ownerId, viewer, recipe, values, consumedAt, mealType }) {
  const result = database.prepare(`
    INSERT INTO health_nutrition_entries (
      user_id, consumed_at, meal_type, title, ${NUTRIENT_KEYS.join(', ')}, source_recipe_id, visibility, created_by
    ) VALUES (@userId, @consumedAt, @mealType, @title, @${NUTRIENT_KEYS.join(', @')}, @sourceRecipeId, @visibility, @viewer)
  `).run({
    userId: ownerId,
    consumedAt,
    mealType,
    title: recipe.title,
    ...Object.fromEntries(NUTRIENT_KEYS.map((/** @type {string} */ key, /** @type {number} */ i) => [key, values[i]])),
    sourceRecipeId: recipe.id,
    visibility: defaultVisibilityFor(database, ownerId, 'nutrition'),
    viewer,
  });
  return database.prepare('SELECT * FROM health_nutrition_entries WHERE id = ?').get(result.lastInsertRowid);
}

/**
 * POST /nutrition/entries/from-recipe - "I ate this" (#1327).
 * Body: { recipe_id, portions, consumed_at, meal_type?, user_id? }
 *
 * UNTER /health UND NICHT UNTER /recipes: geschrieben wird in das Tagebuch, also
 * misst der Modul-Riegel am Pfad `health: write` - ein Mitglied mit `meals: read`
 * darf sein eigenes Essen erfassen. Das Rezept wird dabei nur gelesen, und
 * dafuer fragt die Route `meals` selbst (requireMealsRead).
 *
 * DIE ZEILE BEKOMMT ZAHLEN (und source_recipe_id nur zum Nachlesen im
 * Essensplan, #1328): ein spaeter geaendertes oder geloeschtes Rezept aendert
 * nicht, was jemand schon gegessen hat.
 */
router.post('/nutrition/entries/from-recipe', requireMealsRead, validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  const viewer = viewerId(req);
  const b = req.body;

  const consumedAt = v.datetime(b.consumed_at, 'consumed_at', true, wallClockInput());
  if (consumedAt.error || !consumedAt.value) return badRequest(res, [consumedAt.error || 'consumed_at is required.']);

  const owner = /** @type {any} */ (resolveOwner(req, viewer));
  if (owner.error) return res.status(owner.status).json({ error: owner.error, code: owner.status });

  const database = db.get();
  const recipe = loadLoggableRecipe(database, b.recipe_id, res);
  if (!recipe) return;

  const values = recipeIntakeValues(recipe, b.portions);
  if (!values) return badRequest(res, [`A nutrient must not exceed ${MAX_NUTRIENT}.`]);

  const row = insertRecipeIntake(database, {
    ownerId: owner.ownerId,
    viewer,
    recipe,
    values,
    consumedAt: consumedAt.value,
    mealType: b.meal_type ?? null,
  });
  res.status(201).json({ data: row });
});

/**
 * POST /nutrition/entries/from-meal - log a planned meal for one or more people (#1328).
 * Body: { meal_id, entries: [{ user_id?, portions }] }
 *
 * Reads the meal's own `date`, `meal_type` and `start_time` on the server (never
 * `new Date()`), checks care grants for every person before writing anything,
 * and writes one copied intake row per person in one transaction using the
 * shared helper from #1327. No unique constraint: logging twice writes twice.
 */
router.post('/nutrition/entries/from-meal', requireMealsRead, validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  const viewer = viewerId(req);
  const b = req.body;
  const database = db.get();

  const meal = /** @type {any} */ (database.prepare(
    'SELECT id, date, meal_type, start_time, recipe_id FROM meals WHERE id = ?',
  ).get(b.meal_id));
  if (!meal) return res.status(404).json({ error: 'Meal not found.', code: 404, reason: 'health_nutrition_meal_not_found' });
  if (meal.recipe_id === null) {
    return res.status(400).json({
      error: 'This planned meal has no recipe.',
      code: 400,
      reason: 'health_nutrition_meal_no_recipe',
    });
  }

  const recipe = loadLoggableRecipe(database, meal.recipe_id, res);
  if (!recipe) return;

  /** @type {{ ownerId: number, values: (number|null)[] }[]} */
  const prepared = [];
  for (const entry of b.entries) {
    const owner = /** @type {any} */ (resolveOwner({ body: { user_id: entry.user_id } }, viewer));
    if (owner.error) return res.status(owner.status).json({ error: owner.error, code: owner.status });

    const values = recipeIntakeValues(recipe, entry.portions);
    if (!values) return badRequest(res, [`A nutrient must not exceed ${MAX_NUTRIENT}.`]);

    prepared.push({ ownerId: owner.ownerId, values });
  }

  // The day comes strictly from the meal row's own date key.
  const consumedAt = `${meal.date}T${meal.start_time || '12:00'}`;
  const rows = withTx(database, () => prepared.map(({ ownerId, values }) => insertRecipeIntake(database, {
    ownerId,
    viewer,
    recipe,
    values,
    consumedAt,
    mealType: meal.meal_type ?? null,
  })));

  res.status(201).json({ data: rows });
});

// PATCH /nutrition/entries/:id
router.patch('/nutrition/entries/:id', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const id = pathId(req);
  if (!id) return res.status(400).json({ error: 'Invalid ID.', code: 400 });

  const w = writableClause('', viewer);
  const existing = db.get().prepare(`SELECT id FROM health_nutrition_entries WHERE id = ? AND ${w.sql}`).get(id, ...w.params);
  if (!existing) return res.status(404).json({ error: 'Entry not found.', code: 404, reason: 'health_nutrition_entry_not_found' });

  const b = req.body || {};
  const fields = {};
  const checks = [];

  if (b.title !== undefined) { const r = v.str(b.title, 'title', { max: v.MAX_TITLE }); checks.push(r); if (!r.error) fields.title = r.value; }
  if (b.consumed_at !== undefined) { const r = v.datetime(b.consumed_at, 'consumed_at', true, wallClockInput()); checks.push(r); if (!r.error) fields.consumed_at = r.value; }
  // meal_type aus MEAL_TYPES oder null (leert es): das Schema (#2810).
  if (b.meal_type !== undefined) fields.meal_type = b.meal_type;
  if (b.note !== undefined) { const r = v.str(b.note, 'note', { max: v.MAX_TEXT, required: false }); checks.push(r); if (!r.error) fields.note = r.value; }
  // null laesst die Sichtbarkeit stehen.
  if (b.visibility) fields.visibility = b.visibility;
  // Eine ausdrueckliche 0 kommt als 0 an, null leert den Wert.
  for (const key of NUTRIENT_KEYS) {
    if (b[key] !== undefined) fields[key] = b[key];
  }

  const errors = v.collectErrors(checks);
  if (errors.length) return badRequest(res, errors);

  applyUpdate('health_nutrition_entries', id, fields);
  res.json({ data: db.get().prepare('SELECT * FROM health_nutrition_entries WHERE id = ?').get(id) });
});

// DELETE /nutrition/entries/:id
router.delete('/nutrition/entries/:id', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const id = pathId(req);
  if (!id) return res.status(400).json({ error: 'Invalid ID.', code: 400 });

  const w = writableClause('', viewer);
  const existing = db.get().prepare(`SELECT id FROM health_nutrition_entries WHERE id = ? AND ${w.sql}`).get(id, ...w.params);
  if (!existing) return res.status(404).json({ error: 'Entry not found.', code: 404, reason: 'health_nutrition_entry_not_found' });

  db.get().prepare('DELETE FROM health_nutrition_entries WHERE id = ?').run(id);
  res.status(204).end();
});

// --------------------------------------------------------
// GET /nutrition/summary?user_id=&date= - heute gegen das Ziel
// --------------------------------------------------------

/**
 * The answer of GET /nutrition/summary without `date`, today's; also read by
 * GET /summary (summary.ts).
 * @param {number} viewer
 * @param {any} query
 */
export function readNutritionToday(viewer, query) {
  const ownerId = query.user_id ? parseInt(query.user_id, 10) : viewer;
  return nutritionSummaryFor(db.get(), viewer, ownerId, todayKey(db.get()));
}

/**
 * Die eine Zahl, fuer die dieser Tab gebaut ist. Ohne `date` gilt `todayKey()`,
 * also der Kalendertag der HAUSHALTSZONE - `toISOString().slice(0, 10)` waere
 * der UTC-Tag und lieferte je nach Zone und Uhrzeit die Bilanz des Nachbartags.
 *
 * Gerechnet wird in services/health-nutrition.js, weil /dashboard dieselbe
 * Antwort braucht: zwei Rechnungen waeren zwei Zahlen, und die Kachel wuerde
 * dem Tab widersprechen.
 */
router.get('/nutrition/summary', validateRequest(), (req, res) => {
  const viewer  = viewerId(req);
  // `user_id` ist eine ganze Zahl ab 1 oder fehlt: das Schema (#2810).
  const ownerId = req.query.user_id ? parseInt(req.query.user_id, 10) : viewer;

  const dateCheck = v.date(req.query.date, 'date', false);
  if (dateCheck.error) return badRequest(res, [dateCheck.error]);
  const dayKey = dateCheck.value || todayKey(db.get());

  res.json({ data: nutritionSummaryFor(db.get(), viewer, ownerId, dayKey) });
});

export default router;
