/**
 * The cook of a meal and the mark that names them on its card.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { foreign, type Markup } from '/utils/lit-draw.ts';
import { renderAvatarStack } from '/components/user-multi-select.js';
import { state } from './state.ts';
import type { Meal } from './types.ts';

/**
 * Der Koch einer Mahlzeit als Person, wie `renderAvatarStack()` und
 * `withChosenPeople()` sie lesen - oder null. Die Leseabfragen liefern ihn
 * flach neben der Mahlzeit (`cook_user_id`, `cook_name`, `cook_color`), im
 * Planer wie in der Uebersicht.
 *
 * DAS BILD KOMMT AUS DER MITGLIEDERLISTE, nicht aus der Mahlzeit: der Server
 * haengt es nicht mehr an jede Zeile. Ein Koch, der kein Mitglied (mehr) ist,
 * steht dort nicht und zeigt seine Initialen auf seiner Farbe.
 */
export function mealCook(meal: Meal | null | undefined) {
  if (!meal?.cook_user_id) return null;
  return {
    id: meal.cook_user_id,
    display_name: meal.cook_name ?? '',
    color: meal.cook_color ?? null,
    avatar_data: state.members.find((member) => member.id === meal.cook_user_id)?.avatar_data ?? null,
  };
}

/**
 * Das Zeichen "wer kocht" an einer Mahlzeit: der Avatar, dazu der Name fuer
 * Screenreader - die Scheibe traegt ihn sonst nur als `title`, und in einem
 * Knopf waeren zwei Initialen sein ganzer Beitrag zum Namen. Ohne Koch nichts:
 * eine Mahlzeit ohne Koch sieht aus wie bisher.
 */
export function mealCookMark(meal: Meal, { size = 20 } = {}): Markup {
  const cook = mealCook(meal);
  if (!cook) return nothing;
  return html`<span class="meal-card__cook">${foreign(renderAvatarStack([cook], { size, maxVisible: 1 }))}<span class="sr-only">${t('meals.cookNamed', { name: cook.display_name })}</span></span>`;
}
