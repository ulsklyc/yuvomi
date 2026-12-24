/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { html } from 'lit-html';
import { t, getLocale } from '/i18n.js';
import { NUTRIENTS } from '/utils/health-nutrition.ts';
import type { Recipe } from '../types.ts';

/**
 * Die angegebenen Werte je Portion (#1327). `null` heisst "nicht angegeben" und
 * fehlt; 0 ist eine Angabe und steht da.
 */
export function statedNutrients(recipe: Recipe) {
  return NUTRIENTS
    .map((nutrient) => ({ ...nutrient, value: recipe[`nutrition_${nutrient.key}`] as number | null | undefined }))
    .filter((nutrient) => nutrient.value !== null && nutrient.value !== undefined);
}

/** Die Zeilen der Werte, fuer den Abschnitt im Rezeptdetail. */
export function nutritionListMarkup(recipe: Recipe) {
  const number = new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 2 });
  return html`<dl class="recipe-detail__nutrition">${statedNutrients(recipe).map((n) => html`<div class="recipe-detail__nutrient" data-nutrient=${n.key}><dt>${t(n.labelKey)}</dt><dd>${number.format(n.value as number)} ${t(n.unitKey)}</dd></div>`)}</dl>`;
}
