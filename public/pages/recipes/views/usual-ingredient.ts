/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { ingredientMatchKey } from '/shared/ingredient-match-key.ts';
import { state } from '../state.ts';
import { mayManageUsualIngredients } from '../access.ts';
import type { Recipe, RecipeIngredient } from '../types.ts';

/**
 * Ob dieser Haushalt diese Schreibweise als "meist zu Hause" fuehrt (#3792) -
 * UND der Weg, sie von hier aus zu setzen oder zu loesen, statt nur im Einkauf
 * (public/pages/shopping/dialogs/usual-ingredients.ts). Die Markierung gehoert
 * der SCHREIBWEISE, nicht dem Rezept (dieselbe Regel wie bei der
 * Vorrats-Zuordnung, pantry-match.ts): zwei Rezepte mit demselben Namen teilen
 * sie.
 *
 * WIE BEI DER VORRATS-ZUORDNUNG BLEIBT DER ZUSTAND, DIE HANDLUNG GEHT (Regel 2):
 * ohne Schreibrecht auf den Einkauf (`mayManageUsualIngredients()`) steht die
 * Markierung als stiller Text, sonst gar nichts - eine unmarkierte Zutat sagt
 * ohne dieses Recht nichts, denn es gibt nichts zu tun.
 */
export function usuallyAtHomeEl(recipe: Recipe, ing: RecipeIngredient) {
  const key = ingredientMatchKey(ing.name);
  const marked = state.usualIngredients.has(key);
  const mayToggle = mayManageUsualIngredients();

  if (!marked && !mayToggle) return nothing;

  if (!mayToggle) {
    return html`<span class="recipe-detail__ingredient-usual">${t('shopping.usuallyAtHome')}</span>`;
  }

  const label = marked
    ? t('recipes.usuallyAtHomeRemove', { name: ing.name })
    : t('recipes.usuallyAtHomeMark', { name: ing.name });

  return html`<button type="button"
    class="recipe-detail__ingredient-usual recipe-detail__ingredient-usual--button${marked ? ' is-marked' : ''}"
    data-action="toggle-usual-ingredient" data-id="${recipe.id}" data-ingredient="${ing.name}"
    aria-pressed="${marked ? 'true' : 'false'}" aria-label="${label}">${marked ? html`${t('shopping.usuallyAtHome')} ` : nothing}<i data-lucide="house" class="icon-sm" aria-hidden="true"></i></button>`;
}
