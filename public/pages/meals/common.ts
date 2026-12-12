/**
 * Constants, day names and the date helpers of the week.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { t, formatDayMonth } from '/i18n.js';
import { addLocalDays, startOfLocalWeekKey, todayKey } from '/shared/date.js';
import { zonedWeekday } from '/shared/timezone.js';
import { mealTypeList } from '/utils/meal-types.js';
import { state } from './state.ts';

// --------------------------------------------------------
// Konstanten
// --------------------------------------------------------

// Slots, Symbole und Namen kommen aus utils/meal-types.js - der Haushalt darf
// sie umbenennen (#1058), und ein zweiter Ort haette dabei den alten Namen
// behalten.
export const MEAL_TYPES = () => mealTypeList();

export const DAY_NAMES = () => [
  t('meals.dayMo'), t('meals.dayDi'), t('meals.dayMi'), t('meals.dayDo'),
  t('meals.dayFr'), t('meals.daySa'), t('meals.daySo'),
];

// Der VOLLE Wochentagsname fuer Screenreader-Namen (`meals.addMealOnDay`): die
// Spaltenkoepfe tragen nur das Kuerzel („Mo"), und sieben Knoepfe, die alle
// „Mahlzeit hinzufuegen" heissen, sind vorgelesen EIN Knopf (Persona Sam).
// Index = zonedWeekday() (0 = Sonntag), dieselben Keys wie calendar.js.
const DAY_LONG_KEYS = ['dayLongSunday', 'dayLongMonday', 'dayLongTuesday', 'dayLongWednesday', 'dayLongThursday', 'dayLongFriday', 'dayLongSaturday'];
export const dayLongName = (dateKey: string) => t(`calendar.${DAY_LONG_KEYS[zonedWeekday(dateKey) as number]}`);

const EXCLUDED_MEAL_CATEGORY_NAMES = new Set(['Haushalt', 'Drogerie']);

// --------------------------------------------------------
// Datumshelfer
// --------------------------------------------------------

export function getWeekStartOf(dateStr: string) {
  return startOfLocalWeekKey(dateStr, state.weekStart);
}

export function addDays(dateStr: string, n: number) {
  return addLocalDays(dateStr, n);
}

export function isToday(dateStr: string) {
  return dateStr === todayKey();
}

export function formatDayDate(dateStr: string) {
  // Ohne Jahr (Audit F-04): das Wochen-Label in der Nav trägt das Jahr; in den
  // 7 Board-Spalten kollidierte das volle Datum mit dem Wochentagsnamen.
  return formatDayMonth(dateStr);
}

export function mealCategories() {
  return state.categories.filter((c) => !EXCLUDED_MEAL_CATEGORY_NAMES.has(c.name));
}

export function recipeMealTypeOptions() {
  return mealTypeList().map(({ key, label }) => ({ key, label }));
}
