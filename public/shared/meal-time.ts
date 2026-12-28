/**
 * Module: the time of a planned meal (#2676)
 * Purpose: the ONE rule for when a meal of the plan is and how long it takes,
 *          shared by the server (order of the overview) and the pages
 *          (overview, timeline, wall, planner). A meal stores only its OWN
 *          values (`meals.start_time`, `meals.duration_minutes`, NULL = none);
 *          the defaults live here and are never copied into the plan. A
 *          household may move the start of a slot (`meal_type_times`): the
 *          pages set it here, the server passes it as `defaults`.
 *          Times are wall-clock `HH:MM` of the household zone.
 *
 * Imports nothing: server and browser load it.
 */

/** The start time of a meal without one of its own, per type. */
export const MEAL_DEFAULT_TIMES: Readonly<Record<string, string>> = Object.freeze({
  breakfast: '08:00', lunch: '12:30', snack: '15:30', dinner: '18:30',
});

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

let householdTimes: Readonly<Record<string, string>> = MEAL_DEFAULT_TIMES;

/**
 * The household's start times per slot from `/preferences` (`meal_type_times`).
 * A slot it did not set keeps the built-in time; a value that is no object
 * (field missing, failed request) keeps what was there.
 */
export function setHouseholdMealTimes(times: unknown): void {
  if (!times || typeof times !== 'object') return;
  const next: Record<string, string> = { ...MEAL_DEFAULT_TIMES };
  for (const [slot, value] of Object.entries(times as Record<string, unknown>)) {
    if (slot in MEAL_DEFAULT_TIMES && typeof value === 'string' && TIME_RE.test(value)) next[slot] = value;
  }
  householdTimes = Object.freeze(next);
}

/** The duration in minutes of a meal without one of its own. */
export const MEAL_DEFAULT_DURATION = 30;

/** The longest duration a meal may carry: one day. */
export const MEAL_MAX_DURATION = 1440;

/** The fields of a meal the rule reads. */
export interface TimedMeal {
  meal_type?: string | null;
  start_time?: string | null;
  duration_minutes?: number | null;
}

/**
 * When a meal is. `endMinute` counts from the start of the meal's day and passes
 * 1440 when the meal runs across midnight; `end` is the clock time. `own` says
 * that the meal carries a time or a duration of its own: only then is the span
 * something somebody planned, and worth showing. `defaults` are the starts of
 * the slots, those of the household unless a caller asks for the built-in ones.
 */
export function mealTime(meal: TimedMeal, defaults: Readonly<Record<string, string>> = householdTimes) {
  const start = meal.start_time || defaults[meal.meal_type ?? ''] || defaults.dinner!;
  const startMinute = Number(start.slice(0, 2)) * 60 + Number(start.slice(3, 5));
  const duration = meal.duration_minutes || MEAL_DEFAULT_DURATION;
  const endMinute = startMinute + duration;
  const clock = endMinute % 1440;
  const end = `${String(Math.floor(clock / 60)).padStart(2, '0')}:${String(clock % 60).padStart(2, '0')}`;
  return { start, startMinute, duration, endMinute, end, own: Boolean(meal.start_time || meal.duration_minutes) };
}

/** Sorts meals of one day by their start. */
export const compareMealsByTime = (a: TimedMeal, b: TimedMeal): number => mealTime(a).startMinute - mealTime(b).startMinute;
