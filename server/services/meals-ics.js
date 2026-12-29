/**
 * Module: meal plan ICS export (#1759)
 * Purpose: the planned meals as a read-only iCalendar feed, generated from the
 *          plan on every fetch - nothing is stored, so a change to the plan is
 *          the next state of the feed. One VEVENT per meal, the recipe in
 *          DESCRIPTION: all-day, or at its time when the meal carries a start
 *          time of its own (#4101). The usual time of a meal type
 *          (public/shared/meal-time.ts) is nothing somebody planned and stays
 *          all-day.
 *
 * WHAT A SUBSCRIBER SEES is what a member with `meals: read` sees on the meal
 * plan: the plan has no row visibility, and the meal types the household hides
 * there (`visible_meal_types`) are left out here too. The permission itself is
 * asked by the route (server/routes/ics-feeds.js).
 *
 * WEEKLY SERIES get their rows only when somebody opens the week, so the feed
 * adds the occurrences that are still pending (the rule of the planner,
 * services/meal-recurrence.js) without writing them. Their UID is (series,
 * day the series planned), before and after the row exists, so an occurrence
 * moved to another day stays the same entry (#4101); a single meal's is its id.
 *
 * The token hangs off the users row, like the other feeds.
 */

import { randomBytes } from 'node:crypto';
import { resolveHouseholdFormats, translate } from '../utils/i18n.js';
import { escapeICSText, foldLine, emptyFeed, findUserIdByFeedToken as sharedFindUserIdByFeedToken } from './ics-export.js';
import { MEAL_DEFAULT_DURATION } from '../../public/shared/meal-time.ts';
import { householdTimeZone, localToUTCOccurrence, shiftDateKey, todayKey } from '../utils/timezone.js';
import { parseMealTypeNames } from '../settings/values.ts';
import { pendingOccurrences } from './meal-recurrence.js';
import { MEAL_COOK_COLUMNS_SQL, MEAL_COOK_JOIN_SQL, cookForNewOccurrence } from './meal-cook.js';
import { visibleMealTypes } from './meals-slices.ts';
import { MEAL_TYPES } from './meals-fields.js';

const FEED_PAST_DAYS = 30;
const FEED_FUTURE_DAYS = 365;

const PRODID = '-//Yuvomi//Meal Plan Feed//DE';
const END_OF_CALENDAR = 'END:VCALENDAR\r\n';

const TYPE_LABEL_KEYS = Object.freeze({
  breakfast: 'meals.typeBreakfast',
  lunch: 'meals.typeLunch',
  dinner: 'meals.typeDinner',
  snack: 'meals.typeSnack',
});

/** @typedef {import('../authorize/index.ts').Database} Database */

/**
 * The stored meals and the pending series occurrences of from..to, in the planner's order.
 * @param {Database} conn
 * @param {string} from
 * @param {string} to
 * @returns {any[]}
 */
function plannedMeals(conn, from, to) {
  const rows = conn.prepare(`
    SELECT m.*,${MEAL_COOK_COLUMNS_SQL}
    FROM meals m
    ${MEAL_COOK_JOIN_SQL}
    WHERE m.date BETWEEN ? AND ?
    ORDER BY m.id ASC
  `).all(from, to);
  const ownIngredients = conn.prepare('SELECT name, quantity FROM meal_ingredients WHERE meal_id = ? ORDER BY id ASC');
  const seriesIngredients = conn.prepare(
    'SELECT name, quantity FROM meal_recurrence_ingredients WHERE template_id = ? ORDER BY id ASC'
  );
  const userName = conn.prepare('SELECT display_name FROM users WHERE id = ?');
  const uidOfSeries = (/** @type {number} */ templateId, /** @type {string} */ date) => `meal-series-${templateId}-${date}@yuvomi`;

  const stored = rows.map((/** @type {any} */ meal) => ({
    ...meal,
    // By the day the series planned, so a moved week stays the same entry (#4101).
    uid: meal.recurrence_template_id && meal.recurrence_date
      ? uidOfSeries(meal.recurrence_template_id, meal.recurrence_date)
      : `meal-${meal.id}@yuvomi`,
    ingredients: ownIngredients.all(meal.id),
  }));
  const pending = pendingOccurrences(conn, from, to).map((/** @type {any} */ { template, date }) => {
    const cookId = cookForNewOccurrence(conn, template.cook_user_id);
    return {
      ...template,
      date,
      uid: uidOfSeries(template.id, date),
      cook_name: cookId === null ? null : /** @type {any} */ (userName.get(cookId)).display_name,
      ingredients: seriesIngredients.all(template.id),
    };
  });

  const visible = new Set(visibleMealTypes(conn));
  // Stable sort: equal day and type keep creation order.
  return [...stored, ...pending]
    .filter((meal) => visible.has(meal.meal_type))
    .sort((a, b) => a.date.localeCompare(b.date) || MEAL_TYPES.indexOf(a.meal_type) - MEAL_TYPES.indexOf(b.meal_type));
}

/**
 * One reader per feed: each linked recipe is read once.
 * @param {Database} conn
 */
function recipeReader(conn) {
  const byId = new Map();
  const recipe = conn.prepare('SELECT notes, preparation, recipe_url FROM recipes WHERE id = ?');
  const ingredients = conn.prepare('SELECT name, quantity, group_title FROM recipe_ingredients WHERE recipe_id = ? ORDER BY id ASC');
  return (/** @type {number|null} */ id) => {
    if (!id) return null;
    if (!byId.has(id)) {
      const row = recipe.get(id);
      byId.set(id, row ? { ...row, ingredients: ingredients.all(id) } : null);
    }
    return byId.get(id);
  };
}

/**
 * Cook, notes, ingredients, preparation, link - each only when there is one.
 * As in the read view of a meal, its own ingredients and link come before the
 * recipe's.
 * @param {any} meal
 * @param {any} recipe
 * @param {string} locale
 */
function describe(meal, recipe, locale) {
  const ingredients = (meal.ingredients.length ? meal.ingredients : recipe?.ingredients ?? [])
    .map((/** @type {any} */ ing, /** @type {number} */ i) => {
      const line = ing.quantity ? `${ing.quantity} · ${ing.name}` : ing.name;
      // Only a synced recipe has groups; the title is on the first ingredient (#2822).
      const group = ing.group_title?.trim();
      return group ? `${i ? '\n' : ''}${group}:\n${line}` : line;
    });
  // Picking a recipe copies its notes into the meal: the same text stands once.
  const notes = [...new Set([meal.notes, recipe?.notes].map((/** @type {string|null} */ text) => text?.trim()).filter(Boolean))];
  const preparation = recipe?.preparation?.trim();
  return [
    meal.cook_name && translate(locale, 'meals.cookNamed', { name: meal.cook_name }),
    ...notes,
    ingredients.length && `${translate(locale, 'meals.ingredientsLabel')}:\n${ingredients.join('\n')}`,
    preparation && `${translate(locale, 'recipes.preparationLabel')}:\n${preparation}`,
    meal.recipe_url || recipe?.recipe_url,
  ].filter(Boolean).join('\n\n');
}

/**
 * The calendar without events: an empty plan, or a subscriber without `meals` (#2615).
 * @param {Database} conn
 */
function buildEmptyMealsFeed(conn) {
  const { locale } = resolveHouseholdFormats(conn);
  return emptyFeed({ prodId: PRODID, calendarName: translate(locale, 'nav.meals') });
}

/**
 * @param {Database} conn
 * @param {Date} [now]
 */
function buildMealsFeed(conn, now = new Date()) {
  const today = todayKey(conn, now);
  const meals = plannedMeals(conn, shiftDateKey(today, -FEED_PAST_DAYS), shiftDateKey(today, FEED_FUTURE_DAYS));

  const { locale } = resolveHouseholdFormats(conn);
  const names = parseMealTypeNames(
    /** @type {any} */ (conn.prepare("SELECT value FROM sync_config WHERE key = 'meal_type_names'").get())?.value ?? null
  );
  const recipeOf = recipeReader(conn);
  const date = (/** @type {string} */ key) => key.replaceAll('-', '');
  const zone = householdTimeZone(conn);
  // The instant of the household's clock, in UTC: no VTIMEZONE is needed, and
  // on the day the clocks change the end is the start plus the duration, never
  // an hour that comes twice or not at all.
  const instant = (/** @type {number} */ ms) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '');
  const when = (/** @type {any} */ meal) => {
    // DTEND is exclusive (RFC 5545).
    if (!meal.start_time) return [`DTSTART;VALUE=DATE:${date(meal.date)}`, `DTEND;VALUE=DATE:${date(shiftDateKey(meal.date, 1))}`];
    const start = Date.parse(localToUTCOccurrence(`${meal.date}T${meal.start_time}:00`, zone));
    const minutes = meal.duration_minutes || MEAL_DEFAULT_DURATION;
    return [`DTSTART:${instant(start)}`, `DTEND:${instant(start + minutes * 60_000)}`];
  };

  const lines = meals.flatMap((meal) => {
    const type = names[meal.meal_type] ?? translate(locale, /** @type {any} */ (TYPE_LABEL_KEYS)[meal.meal_type]);
    const description = describe(meal, recipeOf(meal.recipe_id), locale);
    return [
      'BEGIN:VEVENT',
      `UID:${meal.uid}`,
      `DTSTAMP:${instant(now.getTime())}`,
      ...when(meal),
      `SUMMARY:${escapeICSText(`${type}: ${meal.title}`)}`,
      ...(description ? [`DESCRIPTION:${escapeICSText(description)}`] : []),
      'END:VEVENT',
    ];
  });

  const events = lines.map((line) => `${foldLine(line)}\r\n`).join('');
  return buildEmptyMealsFeed(conn).slice(0, -END_OF_CALENDAR.length) + events + END_OF_CALENDAR;
}

/** @param {Database} conn @param {number} userId */
function getFeedToken(conn, userId) {
  const row = conn.prepare('SELECT meal_feed_token AS t FROM users WHERE id = ?').get(userId);
  return /** @type {any} */ (row)?.t ?? null;
}

/** @param {Database} conn @param {number} userId */
function regenerateFeedToken(conn, userId) {
  const token = randomBytes(32).toString('base64url');
  conn.prepare('UPDATE users SET meal_feed_token = ? WHERE id = ?').run(token, userId);
  return token;
}

/** @param {Database} conn @param {number} userId */
function clearFeedToken(conn, userId) {
  conn.prepare('UPDATE users SET meal_feed_token = NULL WHERE id = ?').run(userId);
}

/** @param {Database} conn @param {string} token */
function findUserIdByFeedToken(conn, token) {
  return sharedFindUserIdByFeedToken(conn, 'meal_feed_token', token);
}

export {
  buildMealsFeed, buildEmptyMealsFeed,
  getFeedToken, regenerateFeedToken, clearFeedToken, findUserIdByFeedToken,
};
