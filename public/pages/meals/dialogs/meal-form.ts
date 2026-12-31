/**
 * The fields of the meal dialog: meal type chips, the ingredients of the recipe, the form.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { html, nothing } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { fieldDefault, foreign, type Markup } from '/utils/lit-draw.ts';
import { t, formatDateInput } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { DEFAULT_CATEGORY_NAME } from '/utils/shopping-categories.ts';
import { mayTransferMealToShopping } from '/utils/kitchen-transfer.ts';
import { ingredientRowHTML, numberIngredientRows } from '/utils/ingredient-row.ts';
import { state } from '../state.ts';
import { MEAL_TYPES, mealCategories } from '../common.ts';
import { cookPicker } from './meal-cook.ts';
import { mealReminderSection } from './meal-reminder.ts';
import { mealTimeFields } from './meal-time.ts';
import { advancedSectionMarkup } from '/utils/fold-markup.ts';
import type { Meal, MealIngredient, MealModalOptions, Recipe } from '../types.ts';

/** Beschriftung des Zutaten-Aufklappers: "Zutaten · 6" (wie "Geplant · n" im Budget). */
/* Die Mahlzeitart als Radiogruppe aus Chips (buildModalContent): Klick und
 * Pfeiltasten waehlen, das versteckte `#modal-type` haelt den Wert. Roving
 * tabindex wie beim Segment: EIN Tab-Halt, die Pfeile wandern. */
export function wireMealTypeChips(panel: HTMLElement) {
  const group = panel.querySelector?.<HTMLElement>('#modal-type-chips');
  const field = panel.querySelector?.<HTMLInputElement>('#modal-type');
  if (!group || !field) return;
  const chips = () => [...group.querySelectorAll<HTMLElement>('[data-meal-type]')];
  const select = (chip: HTMLElement, { focus = false } = {}) => {
    for (const other of chips()) {
      const on = other === chip;
      other.setAttribute('aria-checked', String(on));
      other.tabIndex = on ? 0 : -1;
      other.classList.toggle('filter-chip--active', on);
    }
    if (field.value !== chip.dataset.mealType) {
      field.value = chip.dataset.mealType!;
      field.dispatchEvent(new Event('change', { bubbles: true }));
    }
    if (focus) chip.focus();
  };
  group.addEventListener('click', (e: MouseEvent) => {
    const chip = (e.target as Element).closest<HTMLElement>('[data-meal-type]');
    if (chip) select(chip);
  });
  group.addEventListener('keydown', (e: KeyboardEvent) => {
    const list = chips();
    const i = list.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    const step = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>)[e.key];
    if (!step) return;
    e.preventDefault();
    const dir = getComputedStyle(group).direction === 'rtl' && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') ? -step : step;
    select(list[(i + dir + list.length) % list.length], { focus: true });
  });
}

/**
 * Die Zutaten, die fuer eine Mahlzeit aus dem REZEPT gelten: nur solange sie
 * keine eigenen hat (dieselbe Regel wie der Server, mealPlanSource).
 */
export function recipeIngredientsOf(meal: Meal | null | undefined): MealIngredient[] {
  if (!meal?.recipe_id || meal.ingredients?.length) return [];
  const recipe = state.recipes.find((r) => r.id === meal.recipe_id);
  return Array.isArray(recipe?.ingredients) ? recipe.ingredients : [];
}

/** What the shopping lists say about an ingredient (#3968), '' when they say nothing. */
export function ingredientStateLabel(ing: MealIngredient) {
  if (ing.shopping_state === 'open') return t('meals.ingredientOnList');
  return ing.shopping_state === 'bought' ? t('meals.ingredientBought') : '';
}

/**
 * Macht aus der Leseliste der Rezeptzutaten eigene, bearbeitbare Zeilen -
 * beim Tipp auf "Anpassen" und wenn ein anderes Rezept gewaehlt wird (das
 * die Zeilen ohnehin neu fuellt).
 */
export function recipeIngredientsToRows(panel: HTMLElement, ingredients: MealIngredient[] | null = null) {
  const block = panel.querySelector('#meal-recipe-ingredients');
  const own = panel.querySelector<HTMLElement>('#meal-own-ingredients');
  // Nur solange die Leseliste steht (die eigenen Zeilen verborgen sind).
  if (!block || !own || own.hidden !== true) return;
  const list = own.querySelector('#ingredient-list');
  if (ingredients && list) {
    list.replaceChildren();
    list.insertAdjacentHTML('beforeend', ingredients.map((ing) => ingredientRowHTML({
      name: ing.name,
      quantity: ing.quantity ?? '',
      category: ing.category ?? DEFAULT_CATEGORY_NAME,
      categories: mealCategories(),
    })).join(''));
    numberIngredientRows(list);
    if (window.lucide) window.lucide.createIcons({ el: list });
  }
  block.querySelector('.meal-recipe-ingredients__head')?.remove();
  block.querySelector('.meal-recipe-ingredients__list')?.remove();
  own.hidden = false;
  const label = document.createElement('label');
  label.className = 'form-label';
  label.textContent = t('meals.ingredientsLabel');
  block.prepend(label);
}

export function mealFormMarkup({ mode, date, mealType, meal, recipeId = null }: MealModalOptions | { mode: 'create'; date?: string; mealType?: string; meal?: undefined; recipeId?: number | null }): Markup {
  const isEdit   = mode === 'edit';
  const isRecurring = isEdit && meal.recurrence_template_id;
  // MAHLZEITART ALS CHIPS WIE IM REZEPT-DIALOG (Critique 2026-10-16, D4).
  // Rezept und Mahlzeit fragten dieselbe Sache einmal als Chips, einmal als
  // Auswahlliste. Hier ist es eine Einfachauswahl: dieselben Chips, als
  // Radiogruppe (genau einer gewaehlt). Das versteckte Feld `#modal-type`
  // traegt den Wert - Speichern, Dirty-Check und Tests lesen es wie vorher.
  const types = MEAL_TYPES();
  const chosenType = types.some((mt) => mt.key === mealType) ? mealType : types[0]?.key;
  const typeChips = types.map((mt) => {
    const on = mt.key === chosenType;
    return html`<button type="button" class="filter-chip meal-type-chip${on ? ' filter-chip--active' : ''}" role="radio"
              data-meal-type="${mt.key}" aria-checked="${on}" tabindex="${on ? '0' : '-1'}">${mt.label}</button>`;
  });

  const listOpts = state.lists.map((l) => html`<option value="${l.id}">${l.name}</option>`);

  // Die Zeilen baut der geteilte Baustein als String (utils/ingredient-row.ts).
  const ingRows = isEdit && meal.ingredients?.length
    ? meal.ingredients.map((ing) => ingredientRowHTML({
        name: ing.name,
        quantity: ing.quantity ?? '',
        id: ing.id,
        category: ing.category ?? DEFAULT_CATEGORY_NAME,
        categories: mealCategories(),
      })).join('')
    : '';
  const ingRowsMarkup = ingRows ? foreign(ingRows) : nothing;

  const hasIngOpen = isEdit && meal.ingredients?.some((i) => !i.on_shopping_list);
  // Der Abschnitt „Auf die Einkaufsliste" entfaellt GANZ, wenn der Server den
  // Transfer abwiese (#1290) - ein Auswahlfeld ohne Knopf verspraeche dasselbe.
  const canTransfer = hasIngOpen && mayTransferMealToShopping(meal.id);

  const chosenRecipeId = isEdit ? meal.recipe_id : recipeId;
  const recipeOption = (r: Recipe) => html`<option value="${r.id}" ?selected=${chosenRecipeId === r.id}>${r.title}</option>`;
  // Optgroups nur, sobald gespiegelte Rezepte wirklich vorkommen: ohne Mirror-
  // Account bleibt die flache Liste von vorher unverändert (kein UI-Rauschen).
  const hasMirroredRecipes = state.recipes.some((r) => r.source !== 'native');
  const mirroredSources = [...new Set(state.recipes.map((r) => r.source).filter((s) => s !== 'native'))].sort();
  const recipeOptions = hasMirroredRecipes
    ? [
      html`<option value="">${t('meals.savedRecipePlaceholder')}</option>`,
      html`<optgroup label="${t('recipes.sourceNative')}">${state.recipes.filter((r) => r.source === 'native').map(recipeOption)}</optgroup>`,
      ...mirroredSources.map((s) => html`<optgroup label="${t(`recipes.source${s![0].toUpperCase()}${s!.slice(1)}`)}">${state.recipes.filter((r) => r.source === s).map(recipeOption)}</optgroup>`),
    ]
    : [
      html`<option value="">${t('meals.savedRecipePlaceholder')}</option>`,
      ...state.recipes.map(recipeOption),
    ];

  // Wie beim Bearbeiten einer Mahlzeit mit Rezept: aus der Rezept-Spalte
  // geoeffnet, steht die Rezeptauswahl offen da, damit sichtbar ist, WOHER Titel
  // und Zutaten kommen.
  // (Bis R17 Schritt 5 oeffnete auch `isRecurring` den Abschnitt - der
  // Serien-Umfang stand darin. Er steht jetzt oben, siehe `scopeHtml`.)
  const advancedOpen = (isEdit && (!!meal.recipe_id || !!meal.notes || !!meal.recipe_url)) || Boolean(recipeId);

  // DER SERIEN-UMFANG STEHT OBEN (R17 Schritt 5, Critique 2026-10-07 A4 P2).
  // "Aenderung anwenden auf" entscheidet, was Speichern tut - und stand als
  // letztes Feld hinter "Weitere Einstellungen", mobil bei y 1813 von 1899px.
  // Nur die POSITION wechselt: dieselben Knoten mit denselben ids, die
  // Verdrahtung (Wiederholungs-Ende zeigen, Koch der Vorlage zeigen) greift
  // unveraendert.
  const scope = isRecurring ? html`
    <div class="meal-recurrence-note">
      <i data-lucide="repeat-2" class="icon-sm" aria-hidden="true"></i>
      <span>${t('meals.recurrenceEditHint')}</span>
    </div>
    <div class="form-group">
      <label class="form-label" for="modal-edit-scope">${t('meals.editScopeLabel')}</label>
      <select class="form-input" id="modal-edit-scope">
        <option value="single">${t('meals.editScopeSingle')}</option>
        <option value="series">${t('meals.editScopeSeries')}</option>
      </select>
    </div>
    <div class="form-group" id="modal-repeat-until-group" hidden>
      <label class="form-label" for="modal-repeat-until">${t('meals.recurrenceUntilLabel')}</label>
      <yuvomi-datepicker type="date" id="modal-repeat-until"
                         value="${meal.recurrence_end_date ? formatDateInput(meal.recurrence_end_date) : ''}"></yuvomi-datepicker>
      <p class="form-hint">${t('meals.recurrenceUntilHint')}</p>
    </div>` : nothing;

  // PORTIONEN STATT FAKTOR (R24, E12): hier stand ein Zahlenfeld
  // „Zutaten skalieren" (Schritt 0,1), das nur mit gewaehltem Rezept wirkte
  // und sonst still blieb. Der Stepper erscheint, sobald ein Rezept die
  // Zeilen fuellt, und rechnet sie in dessen Portionen um - derselbe
  // Baustein wie im Rezept (utils/servings-stepper.ts).
  const advancedFields = html`
    <div class="form-group">
      <label class="form-label" for="modal-recipe-id">${t('meals.savedRecipeLabel')}</label>
      <select class="form-input" id="modal-recipe-id">${recipeOptions}</select>
    </div>

    <div class="form-group meal-servings" id="modal-servings-slot" hidden></div>
    <div class="form-group">
      <button class="btn btn--secondary btn--sm meal-save-as-recipe" id="modal-save-as-recipe" type="button">${t('meals.saveAsRecipe')}</button>
    </div>

    <div class="form-group">
      <label class="form-label" for="modal-notes">${t('meals.notesLabel')}</label>
      <textarea class="form-input" id="modal-notes" rows="2"
                placeholder="${t('meals.notesPlaceholder')}" .value=${live(isEdit && meal.notes ? meal.notes : '')}></textarea>
    </div>

    <div class="form-group">
      <label class="form-label" for="modal-recipe-url">${t('meals.recipeUrlLabel')}</label>
      <input type="url" class="form-input" id="modal-recipe-url"
             placeholder="${t('meals.recipeUrlPlaceholder')}"
             ${fieldDefault(isEdit && meal.recipe_url ? meal.recipe_url : '')}>
    </div>

    ${isEdit ? nothing : html`
    <div class="meal-recurrence-option">
      ${foreign(formSwitchRowHtml({ label: t('meals.recurrenceLabel'), hint: t('meals.recurrenceHint'), hintId: 'modal-repeat-weekly-hint', attrs: { id: 'modal-repeat-weekly' } }))}
      <div class="form-group" id="modal-repeat-until-group" hidden>
        <label class="form-label" for="modal-repeat-until">${t('meals.recurrenceUntilLabel')}</label>
        <yuvomi-datepicker type="date" id="modal-repeat-until" value=""></yuvomi-datepicker>
        <p class="form-hint">${t('meals.recurrenceUntilHint')}</p>
      </div>
    </div>`}`;

  const when = html`
    <div class="form-group">
      <span class="form-label" id="modal-type-label">${t('meals.mealTypeLabel')}</span>
      <div class="meal-type-chips" id="modal-type-chips" role="radiogroup" aria-labelledby="modal-type-label">${typeChips}</div>
      <input type="hidden" id="modal-type" ${fieldDefault(chosenType ?? '')}>
    </div>
    <div class="form-group">
      <label class="form-label" for="modal-date">${t('meals.dateLabel')}</label>
      <yuvomi-datepicker type="date" id="modal-date" value="${formatDateInput(date)}"></yuvomi-datepicker>
    </div>
    ${mealTimeFields(isEdit ? meal : null, chosenType ?? '')}
`;
  const name = html`
    <div class="form-group" style="position:relative;">
      <label class="form-label" for="modal-title">${t('common.nameLabel')}${foreign(REQUIRED_MARK)}</label>
      <input type="text" class="form-input" id="modal-title" required
             placeholder="${t('meals.titlePlaceholder')}"
             ${fieldDefault(isEdit ? meal.title : '')}
             autocomplete="off" role="combobox" aria-autocomplete="list"
             aria-expanded="false" aria-controls="modal-autocomplete">
      <div id="modal-autocomplete" class="meal-modal__autocomplete" role="listbox"
           aria-label="${t('meals.suggestionsLabel')}" hidden></div>
    </div>
`;
  // NAME ZUERST, IMMER (Re-Critique 2026-09-28 A4 P2-9 fuer den Slot;
  // Critique 2026-10-16 D4 fuer jeden Weg). Der Name ist das Pflichtfeld und
  // traegt die Rezeptvorschlaege des Autocompletes; er steht oben und bekommt
  // den Fokus. Vorher fuehrte ohne Slot (FAB, Kurzbefehl) das Datum - der
  // Dialog fokussierte "Datum", das Pflichtfeld stand an dritter Stelle.
  // Darunter Mahlzeitart (Chips) und Tag.
  // EINE FORM FUER DIE ZUTATEN EINER BESTEHENDEN MAHLZEIT (R24, Critique
  // G3-Mahlzeiten-P3-3). Bis R24 standen sie in zwei Formen: aus dem Rezept als
  // Leseliste mit „Anpassen", mit eigenen Zutaten als Aufklapper „Zutaten · 6"
  // (R17 Schritt 5, damals gegen 104px je Zeile). Jetzt immer als Leseliste
  // mit der Menge vorn und „Anpassen", das die bearbeitbaren Zeilen zeigt -
  // die Liste haelt den Dialog so kurz wie der Aufklapper und zeigt dabei,
  // WAS die Mahlzeit braucht. Beim Anlegen und ohne Zutaten bleiben die
  // Zeilen offen: dort IST die Eingabe die Arbeit.
  const ingFields = html`
      <div class="ingredient-list" id="ingredient-list">${ingRowsMarkup}</div>
      <button class="btn btn--secondary add-ingredient-btn" id="add-ingredient-btn" type="button">
        <i data-lucide="plus" class="icon-md" aria-hidden="true"></i>
        ${t('meals.addIngredient')}
      </button>`;
  // DIE ZUTATEN DES REZEPTS STEHEN DA (R23, D13): eine Mahlzeit aus einem
  // Rezept hat keine eigenen Zutaten, bis sie zum ersten Mal auf eine Liste
  // geht - es gelten die des Rezepts (services/kitchen-handover.js,
  // mealPlanSource). „Anpassen" macht sie zu eigenen Zeilen dieser Mahlzeit
  // (recipeIngredientsToRows).
  const recipeIngs = recipeIngredientsOf(isEdit ? meal : null);
  const ownIngs = isEdit ? (meal.ingredients ?? []) : [];
  const readIngs = recipeIngs.length ? recipeIngs : ownIngs;
  const ingredients = readIngs.length
    ? html`
    <div class="form-group meal-recipe-ingredients" id="meal-recipe-ingredients">
      <div class="meal-recipe-ingredients__head">
        <span class="form-label" id="meal-recipe-ingredients-label">${recipeIngs.length ? t('meals.recipeIngredientsLabel') : t('meals.ingredientsLabel')}</span>
        <button type="button" class="btn btn--ghost btn--sm" id="meal-recipe-ingredients-edit">${t('meals.recipeIngredientsEdit')}</button>
      </div>
      <ul class="meal-recipe-ingredients__list" aria-labelledby="meal-recipe-ingredients-label">
        ${readIngs.map((ing) => html`<li>${ing.quantity ? html`<span class="meal-recipe-ingredients__qty">${ing.quantity}</span> ` : nothing}${ing.name}${ing.shopping_state ? html` <span class="meal-recipe-ingredients__state">· ${ingredientStateLabel(ing)}</span>` : nothing}</li>`)}
      </ul>
      <div id="meal-own-ingredients" hidden>${ingFields}</div>
    </div>`
    : html`
    <div class="form-group">
      <label class="form-label">${t('meals.ingredientsLabel')}</label>${ingFields}
    </div>`;

  // Loeschen links im Dialogfuss (Kanon, R8 H10): am Desktop war eine
  // Mahlzeit sonst nur ueber den Papierkorb der Karte loeschbar. Es geht
  // denselben Weg wie dort (`deleteMeal`: Serienabfrage, Rueckgaengig).
  return html`
    ${scope}
    ${name}${when}
    ${cookPicker(isEdit ? meal : null)}

    ${ingredients}

    ${mealReminderSection({ defaultDate: date, meal: isEdit ? meal : null })}

    ${advancedSectionMarkup(advancedFields, { open: advancedOpen, hint: t('meals.moreDetailsHint') })}

    ${canTransfer ? html`
    <div class="shopping-transfer">
      <div class="shopping-transfer__label">
        <i data-lucide="shopping-cart" class="icon-sm" aria-hidden="true"></i>
        ${t('meals.transferLabel')}
      </div>
      ${state.lists.length ? html`
      <select class="shopping-transfer__select" id="transfer-list-select">${listOpts}</select>
      <button class="btn btn--secondary shopping-transfer__btn" id="transfer-btn" type="button">
        ${t('meals.transferNow')}
      </button>`
      // Ohne Liste stand hier ein Auswahlfeld mit einem deaktivierten
      // `<option>` als Begründung und daneben ein Knopf, der nichts tat - ein
      // Bedienelement, das den Grund seiner Nutzlosigkeit in sich trägt, ist die
      // schlechteste der vier Formen dieses Zustands, weil es bedienbar aussieht
      // (Audit 2026-07-30, P1-A). Der Platzhalter wird beim Verdrahten aus dem
      // geteilten Baustein gefüllt.
      : html`<div id="transfer-missing" class="shopping-transfer__missing"></div>`}
    </div>` : nothing}

    <div class="modal-panel__footer modal-panel__footer--plain">
      ${isEdit ? html`<button type="button" class="btn btn--danger-outline" id="modal-delete" data-delete-name="${meal.title}"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}</button>` : nothing}
      <button class="btn btn--secondary" id="modal-cancel">${t('common.cancel')}</button>
      <button class="btn btn--primary" id="modal-save">${isEdit ? t('common.save') : t('common.add')}</button>
    </div>`;
}
