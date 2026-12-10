/**
 * The read view of a meal (tap on a card).
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { esc } from '/utils/html.js';
import { categoryLabel } from '/utils/shopping-categories.js';
import { openDetailView, closeDetailView, withPrimaryEdit } from '/components/detail-view.js';
import { readRowHtml } from '/utils/read-row.js';
import { renderAvatarStack } from '/components/user-multi-select.js';
import { state, mealsHooks } from '../state.ts';
import { MEAL_TYPES } from '../common.ts';
import { mealCanTransfer, readOnly } from '../access.ts';
import { mealCook } from '../cook.ts';
import { transferMeal } from '../meal-actions.ts';
import { recipeIngredientsOf } from './meal-form.ts';
import type { Meal } from '../types.ts';

// --------------------------------------------------------
// Modal
// --------------------------------------------------------

/**
 * Die Mahlzeit bei `meals: read`: Leseansicht, sonst nichts (Regel 9, Bauart
 * `itemReadHtml()` in pantry.js und shopping.js). Alles, was der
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
export function mealReadHtml(meal: Meal) {
  const typeLabel = MEAL_TYPES().find((mt) => mt.key === meal.meal_type)?.label ?? '';
  // Ohne eigene Zutaten gelten die des Rezepts (recipeIngredientsOf, R23 D13).
  const ownOrRecipe = meal.ingredients?.length ? meal.ingredients : recipeIngredientsOf(meal);
  const ingredients = ownOrRecipe.map((ing) => {
    const line = ing.quantity ? `${ing.quantity} · ${ing.name}` : ing.name;
    return ing.category ? `${line} (${categoryLabel(ing.category)})` : line;
  }).join('\n');
  const recipe = meal.recipe_id ? state.recipes.find((r) => r.id === meal.recipe_id) : null;
  const url = String(meal.recipe_url ?? '').trim();
  const link = /^https?:\/\//i.test(url)
    ? `<a class="meal-read__link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>`
    : esc(url);
  // Der Koch als Wert (#1679): Avatar und Name, keine Auswahl. Der Avatar ist
  // hier Schmuck neben dem ausgeschriebenen Namen und fuer Screenreader stumm.
  const cook = mealCook(meal);
  const cookHtml = cook
    ? `<span class="meal-read__cook"><span aria-hidden="true">${renderAvatarStack([cook], { size: 24, maxVisible: 1 })}</span><span>${esc(cook.display_name)}</span></span>`
    : null;
  return `
    <div class="meal-read detail-view" data-view="read" data-meal-id="${esc(String(meal.id))}">
      <div class="detail-view__rows">
        ${readRowHtml({ icon: 'calendar', label: t('meals.dateLabel'), value: meal.date ? dateText(meal.date, { weekday: true }) : '' })}
        ${readRowHtml({ icon: 'utensils', label: t('meals.mealTypeLabel'), value: typeLabel })}
        ${cookHtml ? readRowHtml({ icon: 'cooking-pot', label: t('meals.cookLabel'), valueHtml: cookHtml }) : ''}
        ${readRowHtml({ icon: 'list', label: t('meals.ingredientsLabel'), value: ingredients, multiline: true })}
        ${readRowHtml({ icon: 'chef-hat', label: t('meals.savedRecipeLabel'), value: recipe?.title ?? '' })}
        ${readRowHtml({ icon: 'align-left', label: t('meals.notesLabel'), value: meal.notes || '', multiline: true })}
        ${readRowHtml({ icon: 'link', label: t('meals.recipeUrlLabel'), valueHtml: link })}
        ${readRowHtml({ icon: 'repeat-2', label: t('meals.recurrenceBadge'), value: meal.recurrence_template_id ? t('meals.recurrenceWeekly') : '' })}
        ${readRowHtml({ icon: 'calendar-range', label: t('meals.recurrenceUntilLabel'), value: meal.recurrence_template_id && meal.recurrence_end_date ? dateText(meal.recurrence_end_date) : '' })}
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
  body.insertAdjacentHTML('beforeend', mealReadHtml(meal));
  const ro = readOnly();
  const leave = (next: () => unknown) => async ({ close }: { close?: (opts: { force: boolean }) => unknown } = {}) => {
    await (close ?? closeDetailView)({ force: true });
    next();
  };
  const actions = ro ? [] : withPrimaryEdit([
    mealCanTransfer(meal) && {
      id: 'meal-read-transfer',
      label: t('common.toShoppingList'),
      icon: 'shopping-cart',
      variant: 'secondary',
      onClick: leave(() => transferMeal(meal.id, null)),
    },
  ], {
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
