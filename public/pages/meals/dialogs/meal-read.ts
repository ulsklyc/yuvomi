/**
 * The read view of a meal (tap on a card).
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { t, formatTime, formatUnit } from '/i18n.js';
import { api } from '/api.js';
import { mealTime } from '/shared/meal-time.ts';
import { dateText } from '/utils/date-format.ts';
import { html, nothing } from 'lit-html';
import { draw, foreign, type Markup } from '/utils/lit-draw.ts';
import { safeUrl } from '/utils/safe-url.ts';
import { categoryLabel } from '/utils/shopping-categories.ts';
import { openDetailView, closeDetailView, withPrimaryEdit } from '/components/detail-view/index.ts';
import { renderAvatarStack } from '/components/user-multi-select.ts';
import { state, mealsHooks, mealsState } from '../state.ts';
import { MEAL_TYPES } from '../common.ts';
import { hasStatedNutrition, mealCanTransfer, mayLogMeal, mayReadHealth, readOnly, reminderAccess } from '../access.ts';
import { mealCook } from '../cook.ts';
import { transferMeal } from '../meal-actions.ts';
import { recipeIngredientsOf } from './meal-form.ts';
import { formatMealReminderText } from './meal-reminder.ts';
import { openMealLogEatenModal } from './meal-log-eaten.ts';
import { readRowTemplate } from './read-rows.ts';
import type { Meal, MealReminder } from '../types.ts';

// --------------------------------------------------------
// Modal
// --------------------------------------------------------

/**
 * Die Mahlzeit bei `meals: read`: Leseansicht, sonst nichts (Regel 9, Bauart
 * `itemReadMarkup()` in pantry/dialogs/item.ts und in
 * shopping/dialogs/item-details.ts). Alles, was der
 * Bearbeiten-Dialog zeigt - Datum, Mahlzeit, Zutaten samt Menge und Kategorie,
 * das gespeicherte Rezept, Notizen, Rezept-Link und die Wiederholung -, als
 * Wert statt als Eingabe; der Name steht im Titel. Notiz, Link, Kategorien und
 * das Serien-Ende stehen NUR im Editor, die Karte zeigt sie nie. Der Link
 * bleibt ein Link: ihn zu oeffnen ist Lesen. „Zutaten skalieren" fehlt, es ist
 * ein Werkzeug des Formulars und kein Wert der Mahlzeit.
 *
 * DIE WIEDERHOLUNG HAT EIN EIGENES ZUSTANDSWORT (`meals.recurrenceWeekly`,
 * „Woechentlich"). Die Beschriftung des Schalters im Formular
 * (`meals.recurrenceLabel`, „Woechentlich wiederholen") ist in jeder Sprache
 * ein Imperativ - als Wert einer Leseansicht waere das eine Aufforderung. Eine
 * Serie kennt nur diesen einen Rhythmus (`repeat_weekly` in
 * server/routes/meals.js); kommt ein zweiter dazu, braucht er sein eigenes Wort.
 */
function formatLoggedBy(entries: { user_id: number }[]): string {
  const counts = new Map<number, number>();
  for (const entry of entries) {
    counts.set(entry.user_id, (counts.get(entry.user_id) ?? 0) + 1);
  }
  const parts: string[] = [];
  for (const [userId, count] of counts) {
    const member = state.members.find((m) => m.id === userId);
    const name = member?.display_name || (userId === mealsState._userId ? (mealsState._userName || t('recipes.logPersonSelf')) : null);
    if (!name) continue;
    parts.push(count > 1 ? `${name} (${count}×)` : name);
  }
  return parts.join(', ');
}

export function mealRead(meal: Meal, reminder: MealReminder | null = null, loggedByText: string = ''): Markup {
  const typeLabel = MEAL_TYPES().find((mt) => mt.key === meal.meal_type)?.label ?? '';
  // Ohne eigene Zutaten gelten die des Rezepts (recipeIngredientsOf, R23 D13).
  const ownOrRecipe = meal.ingredients?.length ? meal.ingredients : recipeIngredientsOf(meal);
  const ingredients = ownOrRecipe.map((ing) => {
    const line = ing.quantity ? `${ing.quantity} · ${ing.name}` : ing.name;
    return ing.category ? `${line} (${categoryLabel(ing.category)})` : line;
  }).join('\n');
  const recipe = meal.recipe_id ? state.recipes.find((r) => r.id === meal.recipe_id) : null;
  const url = String(meal.recipe_url ?? '').trim();
  // Ein Link nur mit http(s); sonst steht die Adresse als Text da, leer keine Zeile.
  const linkRow = /^https?:\/\//i.test(url)
    ? readRowTemplate({ icon: 'link', label: t('meals.recipeUrlLabel'), valueMarkup: html`<a class="meal-read__link" href=${safeUrl(url)} target="_blank" rel="noopener noreferrer">${url}</a>` })
    : readRowTemplate({ icon: 'link', label: t('meals.recipeUrlLabel'), value: url });
  // Der Koch als Wert (#1679): Avatar und Name, keine Auswahl. Der Avatar ist
  // hier Schmuck neben dem ausgeschriebenen Namen und fuer Screenreader stumm.
  const cook = mealCook(meal);
  const cookRow = cook
    ? readRowTemplate({ icon: 'cooking-pot', label: t('meals.cookLabel'), valueMarkup: html`<span class="meal-read__cook"><span aria-hidden="true">${foreign(renderAvatarStack([cook], { size: 24, maxVisible: 1 }))}</span><span>${cook.display_name}</span></span>` })
    : nothing;
  // Time and duration only when somebody planned one (#2676).
  const time = mealTime(meal);
  return html`
    <div class="meal-read detail-view" data-view="read" data-meal-id="${String(meal.id)}">
      <div class="detail-view__rows">
        ${readRowTemplate({ icon: 'calendar', label: t('meals.dateLabel'), value: meal.date ? dateText(meal.date, { weekday: true }) : '' })}
        ${readRowTemplate({ icon: 'utensils', label: t('meals.mealTypeLabel'), value: typeLabel })}
        ${time.own ? readRowTemplate({ icon: 'clock', label: t('meals.startTimeLabel'), value: formatTime(time.start) }) : nothing}
        ${time.own ? readRowTemplate({ icon: 'timer', label: t('meals.durationReadLabel'), value: formatUnit(time.duration, 'minute', { unitDisplay: 'short' }) }) : nothing}
        ${cookRow}
        ${readRowTemplate({ icon: 'list', label: t('meals.ingredientsLabel'), value: ingredients, multiline: true })}
        ${readRowTemplate({ icon: 'chef-hat', label: t('meals.savedRecipeLabel'), value: recipe?.title ?? '' })}
        ${readRowTemplate({ icon: 'align-left', label: t('meals.notesLabel'), value: meal.notes || '', multiline: true })}
        ${linkRow}
        ${readRowTemplate({ icon: 'repeat-2', label: t('meals.recurrenceBadge'), value: meal.recurrence_template_id ? t('meals.recurrenceWeekly') : '' })}
        ${readRowTemplate({ icon: 'calendar-range', label: t('meals.recurrenceUntilLabel'), value: meal.recurrence_template_id && meal.recurrence_end_date ? dateText(meal.recurrence_end_date) : '' })}
        ${reminder ? readRowTemplate({ icon: 'bell', label: t('reminders.sectionTitle'), value: formatMealReminderText(reminder) }) : nothing}
        ${loggedByText ? readRowTemplate({ icon: 'check-circle-2', label: t('meals.logLoggedByLabel'), value: loggedByText }) : nothing}
      </div>
    </div>`;
}

/**
 * DER TIPP AUF DIE KARTE OEFFNET DAS LESEBLATT (R24, E1; Critique
 * G3-Mahlzeiten-P2-2). Bis R24 ging das Bearbeiten-Formular auf - 13 Felder,
 * „Weitere Angaben" offen, 850px hoch -, obwohl die Frage am Kuechentisch „was
 * gibt es, was brauche ich" ist. Jetzt dieselbe Leseansicht wie Termin, Rezept,
 * Inventar (openDetailView): am Desktop als Popover an der Karte, am Telefon
 * als Blatt. Im Fuss EIN Primaerknopf „Bearbeiten" (withPrimaryEdit), davor
 * „Auf die Einkaufsliste" sekundaer, wenn die Mahlzeit noch offene Zutaten hat
 * und beide Rechte stehen. Bei `meals: read` dieselbe Ansicht ohne Fuss
 * (Regel 9). Loeschen bleibt im Formular (benannte Ausnahme der Karte).
 */
export function openMealReadModal(meal: Meal, anchor: HTMLElement | null = null) {
  const body = document.createElement('div');
  let reminder: MealReminder | null = null;
  let loggedByText = '';
  const redraw = () => {
    if (!body.isConnected) return;
    draw(body, mealRead(meal, reminder, loggedByText));
  };
  draw(body, mealRead(meal));
  if (meal.has_reminder && reminderAccess() !== 'none') {
    api.get(`/reminders?entity_type=meal&entity_id=${meal.id}`)
      .then((res) => {
        reminder = res?.data ?? null;
        if (reminder) redraw();
      })
      .catch(() => {});
  }
  const recipe = meal.recipe_id ? state.recipes.find((r) => r.id === meal.recipe_id) ?? null : null;
  if (meal.recipe_id && hasStatedNutrition(recipe) && mayReadHealth()) {
    api.get(`/health/nutrition/entries?from=${encodeURIComponent(meal.date)}&to=${encodeURIComponent(meal.date)}&source_recipe_id=${encodeURIComponent(String(meal.recipe_id))}`)
      .then((res) => {
        const rows = Array.isArray(res?.data) ? res.data as { user_id: number }[] : [];
        loggedByText = formatLoggedBy(rows);
        if (loggedByText) redraw();
      })
      .catch(() => {});
  }
  const ro = readOnly();
  const leave = (next: () => unknown) => async ({ close }: { close?: (opts: { force: boolean }) => unknown } = {}) => {
    await (close ?? closeDetailView)({ force: true });
    next();
  };
  const secondaryActions = [
    mayLogMeal(meal, recipe) && {
      id: 'meal-read-log-eaten',
      label: t('recipes.logEaten'),
      icon: 'utensils',
      variant: 'secondary',
      onClick: leave(() => openMealLogEatenModal(meal, recipe!)),
    },
    !ro && mealCanTransfer(meal) && {
      id: 'meal-read-transfer',
      label: t('common.toShoppingList'),
      icon: 'shopping-cart',
      variant: 'secondary',
      onClick: leave(() => transferMeal(meal.id, null)),
    },
  ].filter(Boolean);
  const actions = ro ? secondaryActions : withPrimaryEdit(secondaryActions, {
    id: 'meal-read-edit',
    label: t('common.edit'),
    onClick: leave(() => mealsHooks.openMealModal!({ mode: 'edit', meal, date: meal.date, mealType: meal.meal_type })),
  });
  openDetailView({
    title: meal.title,
    key: `meal:${meal.id}`,
    anchor,
    sections: [{ node: body }],
    actions,
  });
}
