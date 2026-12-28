/**
 * Geteilte Zutaten-Zeile (Kitchen-Grammatik)
 * Eine Implementierung für Mahlzeiten- und Rezept-Modals — vorher dupliziert als
 * meals.js#ingredientRowHTML (Template) und recipes.js#buildIngredientRow (DOM-API).
 * Markup + Klassen (.ingredient-row*) sind global in layout.css gestylt, da Modals
 * im geteilten Overlay rendern (nicht im modul-spezifischen Seiten-Stylesheet).
 */

import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { rowActionHtml } from '/utils/row-action.ts';
import { DEFAULT_CATEGORY_NAME, categoryLabel } from '/utils/shopping-categories.ts';

type IngredientRowOptions = {
  name?: string | null;
  quantity?: string | number | null;
  id?: number | string | null;
  category?: string;
  categories?: Array<{ name: string }>;
};

/**
 * @param opts
 * @param [opts.name]       Zutatenname
 * @param [opts.quantity]   Menge
 * @param [opts.id]  Bestehende Zutaten-ID (für Update-Sync)
 * @param [opts.category]   Wunsch-Kategorie
 * @param [opts.categories]  Verfügbare Kategorien (bereits gefiltert)
 * @returns HTML-String einer `.ingredient-row`
 */
export function ingredientRowHTML({
  name = '',
  quantity = '',
  id = null,
  category = DEFAULT_CATEGORY_NAME,
  categories = [],
}: IngredientRowOptions = {}): string {
  const resolvedCategory = categories.some((c) => c.name === category)
    ? category
    : (categories[0]?.name ?? DEFAULT_CATEGORY_NAME);

  const catOptions = categories.length
    ? categories.map((c) =>
        `<option value="${esc(c.name)}" ${c.name === resolvedCategory ? 'selected' : ''}>${esc(categoryLabel(c.name))}</option>`
      ).join('')
    : `<option value="${DEFAULT_CATEGORY_NAME}" selected>${t('meals.ingredientCategoryDefault')}</option>`;

  return `
    <div class="ingredient-row" data-ing-id="${id ?? ''}">
      <span class="form-label ingredient-row__label ingredient-row__label--name" aria-hidden="true">${t('meals.ingredientNamePlaceholder')}</span>
      <span class="form-label ingredient-row__label ingredient-row__label--qty" aria-hidden="true">${t('meals.ingredientQtyPlaceholder')}</span>
      <span class="form-label ingredient-row__label ingredient-row__label--cat" aria-hidden="true">${t('meals.ingredientCategoryLabel')}</span>
      <input type="text" class="form-input ingredient-row__name" placeholder="${t('meals.ingredientNamePlaceholder')}" value="${esc(name)}">
      <input type="text" class="form-input ingredient-row__qty" placeholder="${t('meals.ingredientQtyExample')}" value="${esc(quantity)}">
      <select class="form-input ingredient-row__cat" aria-label="${t('meals.ingredientCategoryLabel')}">${catOptions}</select>
      ${rowActionHtml({
        icon: 'x',
        tone: 'danger',
        action: 'remove-ingredient',
        // Name MIT Objekt ("Mehl entfernen"); eine neue, noch leere Zeile hat
        // keins und heisst wie bisher "Zutat entfernen".
        label: String(name ?? '').trim() ? t('common.removeNamed', { name: String(name).trim() }) : t('meals.removeIngredient'),
      })}
    </div>
  `;
}

/**
 * Names the fields of every row after its place in the list ("Zutat 2", "Menge, Zutat 2"):
 * the visible labels stand once, above the first row (shared-widgets.css), and six rows read
 * as six times "Menge" (#1507).
 * Call it after every change of the rows, the numbers move up when a row goes.
 */
export function numberIngredientRows(list: ParentNode | null | undefined): void {
  list?.querySelectorAll('.ingredient-row').forEach((row, i) => {
    const place = `${t('meals.ingredientNamePlaceholder')} ${i + 1}`;
    row.querySelector('.ingredient-row__name')?.setAttribute('aria-label', place);
    row.querySelector('.ingredient-row__qty')?.setAttribute('aria-label', `${t('meals.ingredientQtyPlaceholder')}, ${place}`);
    row.querySelector('.ingredient-row__cat')?.setAttribute('aria-label', `${t('meals.ingredientCategoryLabel')}, ${place}`);
  });
}
