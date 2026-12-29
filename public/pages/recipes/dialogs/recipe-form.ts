/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { isImeComposing } from '/utils/tactile.ts';
import { api } from '/api.js';
import { t, getNumberFormat } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { REQUIRED_MARK } from '/utils/html.ts';
import { draw, foreign } from '/utils/lit-draw.ts';
import { advancedSectionMarkup } from '/utils/fold-markup.ts';
import { openModal as openSharedModal } from '/components/modal/index.ts';
import { wireBlurValidation, reportFieldError } from '/components/form-feedback.ts';
import { DEFAULT_CATEGORY_NAME } from '/utils/shopping-categories.ts';
import { ingredientRowHTML, numberIngredientRows } from '/utils/ingredient-row.ts';
import { normalizeRecipeMealTypes, RECIPE_MEAL_TYPE_KEYS } from '/shared/recipe-meal-types.ts';
import { readOnly } from '../access.ts';
import { mealTypeOptions, mealCategories } from '../data.ts';
import { removeRecipe } from '../recipe-actions.ts';
import { statedNutrients } from '../views/nutrition.ts';
import { NUTRIENTS } from '/utils/health-nutrition.ts';
import { parseAmountInput } from '/utils/money.ts';
import { state, recipesMod } from '../state.ts';
import { renderRecipeList } from '../views/list.ts';
import { selectOwnRecipe } from '../views/select.ts';
import { reportError, stillShown } from '../errors.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import type { DialogHandle } from '/components/modal/index.ts';
import type { Recipe, RecipeIngredient } from '../types.ts';
import { showToast } from '/utils/toast-show.ts';

/* ENTFERNT: openRecipeReadModal (Nur-Lese-Modal fürs Kochen, Audit A1-21).
 *
 * Es zeigte volle Zutatenliste, Notizen und Link - genau das, was jetzt das
 * Aufklapp-Detail der Zeile zeigt, nur ohne Kontextverlust, ohne Overlay und
 * ohne einen zweiten Weg zur selben Information (Kriterium aus distill:
 * „wenn es woanders steht, wiederhole es nicht"). Sein Auslöser war zusätzlich
 * eine Karte mit role="button", die Buttons enthielt.
 *
 * Der Zweck bleibt erfüllt: Lesen erzwingt weiter kein Bearbeiten-Formular. Das
 * Herkunfts-Badge, das hier stand, sitzt jetzt in der Zeilenüberschrift selbst -
 * sichtbar, bevor man überhaupt aufklappt (siehe sourceBadge() weiter oben).
 */

/**
 * Fuss des Rezept-Dialogs nach dem Kanon `[Loeschen links] ... [Abbrechen]
 * [Primaer]` (R8 H10). Loeschen gab es bis dahin nur im Detailkopf und im
 * Zeilenmenue. Gespiegelte Rezepte bleiben ohne: sie gehoeren dem Provider,
 * dieselbe Regel wie in `ROW_ACTIONS`.
 */
export function recipeModalFooter(isEdit: boolean, recipe: Recipe | null) {
  const canDelete = isEdit && recipe?.source === 'native';
  return html`
      <div class="modal-panel__footer modal-panel__footer--plain">
        ${canDelete ? html`<button type="button" class="btn btn--danger-outline" id="recipe-delete"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}</button>` : nothing}
        <button class="btn btn--secondary" id="recipe-cancel">${t('common.cancel')}</button>
        <button class="btn btn--primary" id="recipe-save">${isEdit ? t('common.save') : t('common.add')}</button>
      </div>`;
}

function recipeImportSection(isEdit: boolean) {
  if (isEdit) return nothing;
  return html`
    <div class="form-group recipe-import-group">
      <label class="form-label" for="recipe-import-url">${t('recipes.importUrlLabel')}</label>
      <div class="recipe-import-row">
        <input id="recipe-import-url" class="form-input" type="url" placeholder="${t('recipes.urlPlaceholder')}">
        <button type="button" class="btn btn--secondary" id="recipe-import-btn">${t('recipes.importButton')}</button>
      </div>
      <p class="form-hint" id="recipe-import-status" role="status" aria-live="polite" hidden></p>
      <p class="form-error" id="recipe-import-error" role="alert" hidden></p>
      <p class="form-hint form-hint--warning" id="recipe-import-duplicate" role="status" hidden></p>
    </div>`;
}

function normalizeClientImportUrl(raw: string): string {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : '';
  } catch {
    return '';
  }
}

function appendIngredientRows(ingList: HTMLElement, ingredients: RecipeIngredient[]) {
  ingList.insertAdjacentHTML('beforeend', ingredients.map((i) => ingredientRowHTML({
    name: i.name,
    quantity: i.quantity ?? '',
    category: i.category ?? DEFAULT_CATEGORY_NAME,
    categories: mealCategories(),
  })).join(''));
}

function applyImportedDraft(
  panel: HTMLElement,
  ingList: HTMLElement,
  draft: any,
  fallbackUrl: string,
  setImage: (dataUrl: string | undefined) => void,
) {
  const titleInput = panel.querySelector('#recipe-title') as HTMLInputElement | null;
  if (titleInput && draft.title) titleInput.value = draft.title;
  const prepInput = panel.querySelector('#recipe-preparation') as HTMLTextAreaElement | null;
  if (prepInput) prepInput.value = draft.preparation ?? '';
  const notesInput = panel.querySelector('#recipe-notes') as HTMLTextAreaElement | null;
  if (notesInput && draft.notes) notesInput.value = draft.notes;
  const urlInput = panel.querySelector('#recipe-url') as HTMLInputElement | null;
  if (urlInput) urlInput.value = draft.recipe_url ?? fallbackUrl;

  ingList.replaceChildren();
  appendIngredientRows(ingList, draft.ingredients ?? []);
  if (window.lucide) window.lucide.createIcons({ el: ingList });
  // Also without a picture: the one of an earlier import must not stay.
  setImage(draft.image_data ?? undefined);
  const detailsEl = panel.querySelector('#recipe-url')?.closest('details') as HTMLDetailsElement | null;
  if (detailsEl) detailsEl.open = true;
}

function wireRecipeImport(
  panel: HTMLElement,
  ingList: HTMLElement,
  getDialog: () => DialogHandle,
  setImage: (dataUrl: string | undefined) => void,
) {
  const urlInput = panel.querySelector('#recipe-import-url') as HTMLInputElement | null;
  const btn = panel.querySelector('#recipe-import-btn') as HTMLButtonElement | null;
  const statusEl = panel.querySelector('#recipe-import-status') as HTMLElement | null;
  const errorEl = panel.querySelector('#recipe-import-error') as HTMLElement | null;
  const dupEl = panel.querySelector('#recipe-import-duplicate') as HTMLElement | null;
  if (!urlInput || !btn) return;

  const clearFeedback = () => {
    if (statusEl) { statusEl.textContent = ''; statusEl.className = 'form-hint'; statusEl.hidden = true; }
    if (errorEl) { errorEl.textContent = ''; errorEl.hidden = true; }
    if (dupEl) { dupEl.textContent = ''; dupEl.hidden = true; }
  };
  const showImportError = (text: string) => {
    if (statusEl) { statusEl.textContent = ''; statusEl.hidden = true; }
    if (errorEl) { errorEl.textContent = text; errorEl.hidden = false; }
  };
  const runImport = async () => {
    if (readOnly()) return;
    clearFeedback();
    const validUrl = normalizeClientImportUrl(urlInput.value);
    if (!validUrl) {
      showImportError(t('recipes.importErrorInvalidUrl'));
      urlInput.focus();
      return;
    }
    const owner = recipesMod._container;
    // Saving waits too: a half-filled form would be stored while the page loads.
    const saveBtn = panel.querySelector<HTMLButtonElement>('#recipe-save');
    if (saveBtn) saveBtn.disabled = true;
    btn.disabled = true;
    urlInput.disabled = true;
    if (statusEl) { statusEl.textContent = t('recipes.importLoading'); statusEl.className = 'form-hint'; statusEl.hidden = false; }
    try {
      const res = await api.post('/recipes/from-url', { url: validUrl });
      if (!getDialog().isOpen() || !stillShown(owner)) return;
      applyImportedDraft(panel, ingList, res.data, validUrl, setImage);
      if (statusEl) { statusEl.textContent = t('recipes.importSuccess'); statusEl.className = 'form-hint form-hint--success'; statusEl.hidden = false; }
      if (dupEl && res.data?.duplicate?.title) {
        dupEl.textContent = t('recipes.importDuplicateWarning', { title: res.data.duplicate.title });
        dupEl.hidden = false;
      }
    } catch (err) {
      if (!getDialog().isOpen() || !stillShown(owner)) return;
      showImportError(errorSentence(err, 'recipes.importErrorUnreachable'));
    } finally {
      btn.disabled = false;
      urlInput.disabled = false;
      if (saveBtn) saveBtn.disabled = false;
    }
  };
  btn.addEventListener('click', runImport);
  urlInput.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || isImeComposing(e)) return;
    // The dialog's own Enter handler would press "Add" as well.
    e.preventDefault();
    e.stopPropagation();
    runImport();
  });
}

export function openRecipeModal(mode: string, recipe: Recipe | null = null) {
  // Der Riegel steht VOR jeder Vorbereitung, und er steht HIER, weil FAB,
  // Leerzustand, Zeile, Ueberlaufmenue und Detailkopf alle diesen Weg nehmen.
  // Eine eigene Leseansicht geht nicht auf: die ist der Aufklapper der Zeile
  // bzw. die Detailspalte (siehe readOnly()).
  if (readOnly()) return;
  const isEdit = mode === 'edit';

  const dialog: DialogHandle = openSharedModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('recipes.editRecipe') : t('recipes.addRecipe'),
    size: 'md',
    // Bearbeiten holt am Finger keine Tastatur (R23 D13, R24 S9).
    // Most recipes are still typed: the name keeps the focus, not the import.
    initialFocus: isEdit ? 'edit' : '#recipe-title',
    // UMSCHALT-CHIPS STATT CHECKBOX PLUS BADGE (Re-Critique 2026-09-28,
    // A4 P2-7): jede Option trug eine native Checkbox UND ein Farbbadge -
    // zwei Zeichen fuer eine Wahl; der Kanon fuehrt die native Checkbox
    // fuer Mehrfachauswahl unter "Nicht mehr".
    //
    // Ein eigenes Bild (#1059, Schritt 2) - fuer gespiegelte Rezepte
    // ausgeblendet: die sind hier ohnehin schreibgeschuetzt, ihr Inhalt
    // gehoert dem Provider.
    mount: (body: HTMLElement) => draw(body, html`
      ${recipeImportSection(isEdit)}
      <div class="form-group">
        <label class="form-label" for="recipe-title">${t('common.nameLabel')}${foreign(REQUIRED_MARK)}</label>
        <input id="recipe-title" class="form-input" type="text" required placeholder="${t('recipes.titlePlaceholder')}">
      </div>
      <div class="form-group">
        <span class="form-label" id="recipe-meal-types-label">${t('meals.mealTypeLabel')}</span>
        <div class="recipe-meal-types" id="recipe-meal-types" role="group" aria-labelledby="recipe-meal-types-label">
          ${mealTypeOptions().map((option) => html`
            <button type="button" class="filter-chip recipe-meal-types__chip" data-meal-type="${option.key}" aria-pressed="false">${option.label}</button>
          `)}
          <input type="hidden" id="recipe-meal-types-value" value="">
        </div>
      </div>
      <div class="form-group recipe-servings-field">
        <label class="form-label" for="recipe-servings">${t('recipes.servingsLabel')}</label>
        <input id="recipe-servings" class="form-input" type="number" min="1" max="99" step="1" inputmode="numeric"
               aria-describedby="recipe-servings-hint">
        <p class="form-hint" id="recipe-servings-hint">${t('recipes.servingsHint')}</p>
      </div>
      <div class="form-group">
        <label class="form-label">${t('recipes.ingredientsLabel')}</label>
        <div class="recipe-ingredient-list" id="recipe-ingredient-list"></div>
        <button class="btn btn--secondary recipe-add-ingredient" type="button" id="recipe-add-ingredient"><i data-lucide="plus" class="icon-md" aria-hidden="true"></i>${t('meals.addIngredient')}</button>
      </div>
      <div class="form-group">
        <label class="form-label" for="recipe-preparation">${t('recipes.preparationLabel')}</label>
        <textarea id="recipe-preparation" class="form-input" rows="6" maxlength="20000" placeholder="${t('recipes.preparationPlaceholder')}"></textarea>
      </div>
      ${advancedSectionMarkup(html`
        <fieldset class="recipe-nutrition-field" aria-describedby="recipe-nutrition-hint">
          <legend class="form-label">${t('recipes.nutritionLabel')}</legend>
          <p class="form-hint" id="recipe-nutrition-hint">${t('recipes.nutritionHint')}</p>
          <div class="recipe-nutrition-fields">
            ${NUTRIENTS.map((n) => html`<div class="form-group">
              <label class="form-label" for="recipe-nutrition-${n.key}">${t(n.labelKey)} (${t(n.unitKey)})</label>
              <input id="recipe-nutrition-${n.key}" class="form-input" type="text" inputmode="decimal" autocomplete="off" data-nutrition="${n.key}">
            </div>`)}
          </div>
        </fieldset>
        <div class="form-group">
          <label class="form-label" for="recipe-notes">${t('recipes.notesLabel')}</label>
          <textarea id="recipe-notes" class="form-input" rows="3" placeholder="${t('recipes.notesPlaceholder')}"></textarea>
        </div>
        <div class="form-group" id="recipe-image-group" ?hidden=${isEdit && recipe?.source !== 'native'}>
          <label class="form-label" for="recipe-image">${t('recipes.imageLabel')}</label>
          <div class="recipe-image-editor">
            <button type="button" class="recipe-image-preview" id="recipe-image-preview"
                    aria-label="${t('recipes.imageLabel')}"></button>
            <input class="sr-only" id="recipe-image" type="file" accept="image/png,image/jpeg,image/webp"
                   aria-label="${t('recipes.imageLabel')}" tabindex="-1">
            <button type="button" class="btn btn--secondary btn--sm" id="recipe-image-pick">${t('recipes.imageChoose')}</button>
            <button type="button" class="btn btn--ghost btn--sm" id="recipe-image-remove">${t('recipes.imageRemove')}</button>
          </div>
          <p class="form-hint">${t('recipes.imageHint')}</p>
        </div>
        <div class="form-group">
          <label class="form-label" for="recipe-url">${t('recipes.urlLabel')}</label>
          <input id="recipe-url" class="form-input" type="url" placeholder="${t('recipes.urlPlaceholder')}">
        </div>`,
        { open: isEdit && (!!recipe!.notes || !!recipe!.recipe_url || statedNutrients(recipe!).length > 0), hint: t('recipes.moreDetailsHint') })}
      ${recipeModalFooter(isEdit, recipe)}
    `),
    onSave(panel) {
      panel.querySelector('#recipe-title').value = isEdit ? recipe!.title : '';
      panel.querySelector('#recipe-preparation').value = isEdit && recipe!.preparation ? recipe!.preparation : '';
      panel.querySelector('#recipe-notes').value = isEdit && recipe!.notes ? recipe!.notes : '';
      panel.querySelector('#recipe-url').value = isEdit && recipe!.recipe_url ? recipe!.recipe_url : '';
      panel.querySelector('#recipe-servings').value = isEdit && recipe!.servings ? String(recipe!.servings) : '';
      // `??`, nicht `||`: eine gespeicherte 0 steht als 0 im Feld (#1327).
      panel.querySelectorAll('[data-nutrition]').forEach((field: HTMLInputElement) => {
        const value = isEdit ? recipe![`nutrition_${field.dataset.nutrition}` as keyof Recipe] as number | null | undefined : null;
        // Mit dem Trenner der Region, sonst liest `parseAmountInput` unter de
        // "0.125" als gruppiert und weist es beim naechsten Speichern ab.
        field.value = value == null ? '' : getNumberFormat({ useGrouping: false, maximumFractionDigits: 20 }).format(value);
      });

      /* BILD (#1059, Schritt 2) - dasselbe Vorgehen wie beim Gegenstandsfoto:
       * Auswahl, Zuschnitt und Groessenpruefung macht `pickCroppedImage`.
       *
       * `bildStand` traegt DREI Zustaende, und die dritte ist der Grund fuer die
       * Fallunterscheidung beim Speichern: `undefined` heisst "nicht angefasst"
       * (der Server laesst das gespeicherte Bild stehen), `null` heisst "entfernt",
       * eine Data-URL heisst "das hier". Ohne den Unterschied schickte jedes
       * Speichern eines bebilderten Rezepts entweder null (Bild weg) oder muesste
       * die ganze Data-URL erneut hochladen. */
      let bildStand: string | null | undefined;
      const bildVorschau = panel.querySelector('#recipe-image-preview');
      const bildInput = panel.querySelector('#recipe-image');
      const zeigeBild = () => {
        if (!bildVorschau) return;
        bildVorschau.replaceChildren();
        // Beim Bearbeiten kommt das gespeicherte Bild ueber die Route, nicht aus
        // den Listendaten - dort steht nur das Flag (die Data-URL waere zu gross).
        const quelle = bildStand !== undefined
          ? bildStand
          : (isEdit && recipe?.has_own_image ? `/api/v1/recipes/${recipe.id}/image` : null);
        // Ohne Bild gibt es nichts zu entfernen (#1507).
        const entfernen = panel.querySelector('#recipe-image-remove');
        if (entfernen) entfernen.hidden = !quelle;
        if (quelle) {
          const img = document.createElement('img');
          img.className = 'recipe-image-preview__img';
          img.src = quelle;
          img.alt = '';
          bildVorschau.appendChild(img);
        } else {
          bildVorschau.insertAdjacentHTML('beforeend', '<i data-lucide="image-plus" class="icon-md" aria-hidden="true"></i>');
          if (window.lucide) window.lucide.createIcons({ el: bildVorschau });
        }
      };
      zeigeBild();
      bildVorschau?.addEventListener('click', () => bildInput?.click());
      panel.querySelector('#recipe-image-pick')?.addEventListener('click', () => bildInput?.click());
      bildInput?.addEventListener('change', async (e: Event) => {
        const datei = (e.target as HTMLInputElement).files?.[0];
        // Sofort zuruecksetzen: sonst feuert dieselbe Datei nach einem
        // abgebrochenen Zuschnitt kein zweites `change`.
        (e.target as HTMLInputElement).value = '';
        let ImageProblemType = null;
        try {
          const { pickCroppedImage, ImageProblem } = await import('/utils/avatar-crop.ts');
          ImageProblemType = ImageProblem;
          const zugeschnitten = await pickCroppedImage(datei, {
            messageKeys: { dataTooLarge: 'recipes.imageTooLarge' },
          });
          if (zugeschnitten === undefined) return; // abgebrochen
          bildStand = zugeschnitten;
          zeigeBild();
        } catch (err) {
          // Die Pruefung des Bildes sagt ihren Satz; jeder andere Wurf (ein
          // Ladefehler, ein Programmfehler) den allgemeinen, nie seinen
          // eigenen, unuebersetzten Text (#1909).
          showToast(
            ImageProblemType && err instanceof ImageProblemType ? err.sentence : t('common.errorGeneric'),
            'danger',
          );
        }
      });
      panel.querySelector('#recipe-image-remove')?.addEventListener('click', () => {
        bildStand = null;
        zeigeBild();
        // Der gedrueckte Knopf ist jetzt weg, der Fokus geht an seinen Nachbarn.
        panel.querySelector('#recipe-image-pick')?.focus();
      });
      panel.dataset.bildGesetzt = '';
      panel._bildStand = () => bildStand;
      const selectedMealTypes = normalizeRecipeMealTypes((isEdit ? recipe!.meal_types : RECIPE_MEAL_TYPE_KEYS) as string | string[] | null | undefined);
      // Der Dialog vergleicht fuer "Aenderungen verwerfen?" die Werte seiner
      // Felder (modal.js); ein Knopf hat keinen. Das versteckte Feld traegt die
      // Auswahl als Wert - ohne es verwarf Schliessen eine geaenderte Auswahl still.
      const typesValue = panel.querySelector('#recipe-meal-types-value');
      const syncTypesValue = () => {
        typesValue.value = [...panel.querySelectorAll('#recipe-meal-types [aria-pressed="true"]')]
          .map((chip) => chip.dataset.mealType).join(',');
      };
      panel.querySelectorAll('#recipe-meal-types [data-meal-type]').forEach((chip: HTMLElement) => {
        const setPressed = (on: boolean) => {
          chip.setAttribute('aria-pressed', String(on));
          chip.classList.toggle('filter-chip--active', on);
        };
        setPressed(selectedMealTypes.includes(chip.dataset.mealType as string));
        chip.addEventListener('click', () => {
          setPressed(chip.getAttribute('aria-pressed') !== 'true');
          syncTypesValue();
        });
      });
      syncTypesValue();

      const ingList = panel.querySelector('#recipe-ingredient-list');
      if (isEdit && recipe!.ingredients?.length) {
        appendIngredientRows(ingList, recipe!.ingredients);
      }

      numberIngredientRows(ingList);
      panel.querySelector('#recipe-add-ingredient')?.addEventListener('click', () => {
        ingList.insertAdjacentHTML('beforeend', ingredientRowHTML({ categories: mealCategories() }));
        numberIngredientRows(ingList);
        if (window.lucide) window.lucide.createIcons({ el: ingList });
      });

      ingList.addEventListener('click', (e: Event) => {
        const btn = (e.target as Element).closest('[data-action="remove-ingredient"]');
        if (!btn) return;
        btn.closest('.ingredient-row')?.remove();
        numberIngredientRows(ingList);
      });

      if (!isEdit) {
        wireRecipeImport(panel, ingList, () => dialog, (dataUrl) => {
          bildStand = dataUrl;
          zeigeBild();
        });
      }

      panel.querySelector('#recipe-cancel')?.addEventListener('click', () => dialog.close());
      panel.querySelector('#recipe-delete')?.addEventListener('click', () => {
        dialog.close({ force: true });
        removeRecipe(recipe!);
      });
      panel.querySelector('#recipe-save')?.addEventListener('click', () => saveRecipe(panel, mode, recipe, dialog));
      // Pflichtfelder melden sich beim Verlassen inline (geteiltes Muster).
      wireBlurValidation(panel);

      if (window.lucide) window.lucide.createIcons({ el: panel });
    },
  });
}

/** `dialog` ist der Griff des Formulars: die spaete Antwort schliesst nur dieses (#1997). */
export async function saveRecipe(panel: HTMLElement & { _bildStand?: () => string | null | undefined }, mode: string, recipe: Recipe | null, dialog: DialogHandle) {
  // Die Rechte koennen sich aendern, waehrend der Dialog offen steht.
  if (readOnly()) return;
  const saveBtn = panel.querySelector<HTMLButtonElement>('#recipe-save')!;
  const title = panel.querySelector<HTMLInputElement>('#recipe-title')?.value.trim() || '';
  const notes = panel.querySelector<HTMLTextAreaElement>('#recipe-notes')?.value.trim() || null;
  const preparation = panel.querySelector<HTMLTextAreaElement>('#recipe-preparation')?.value.trim() || null;
  const recipe_url = panel.querySelector<HTMLInputElement>('#recipe-url')?.value.trim() || null;
  const meal_types = [...panel.querySelectorAll<HTMLElement>('#recipe-meal-types [aria-pressed="true"]')].map((chip) => chip.dataset.mealType);

  if (!title) {
    // Fehler am Feld statt als ortloser Toast (geteiltes Muster, Critique P1).
    reportFieldError(panel.querySelector('#recipe-title'), t('common.nameRequired'));
    return;
  }

  // Portionen (R24, E12): leer heisst „nicht angegeben", sonst 1 bis 99.
  const servingsField = panel.querySelector<HTMLInputElement>('#recipe-servings');
  const servingsRaw = servingsField?.value.trim() ?? '';
  const servings = servingsRaw === '' ? null : Number(servingsRaw);
  if (servings !== null && (!Number.isInteger(servings) || servings < 1 || servings > 99)) {
    reportFieldError(servingsField, t('recipes.servingsInvalid'));
    return;
  }

  // Werte je Portion (#1327): leer heisst `null` ("nicht angegeben"), 0 bleibt 0.
  const nutrition: Record<string, number | null> = {};
  for (const field of panel.querySelectorAll<HTMLInputElement>('[data-nutrition]')) {
    // Textfeld statt `type="number"`: nur so kommt ein Dezimalkomma an, und
    // Unlesbares ist `NaN` (abgewiesen) statt still leer (= Wert geloescht).
    const value = parseAmountInput(field.value);
    if (value !== null && !(value >= 0 && value <= 100000)) {
      field.closest('details')?.setAttribute('open', '');
      reportFieldError(field, t('recipes.nutritionInvalid'));
      return;
    }
    nutrition[`nutrition_${field.dataset.nutrition}`] = value;
  }

  const ingredients: RecipeIngredient[] = [];
  panel.querySelectorAll<HTMLElement>('.ingredient-row').forEach((row) => {
    const name = row.querySelector<HTMLInputElement>('.ingredient-row__name')?.value.trim() || '';
    const quantity = row.querySelector<HTMLInputElement>('.ingredient-row__qty')?.value.trim() || null;
    const category = row.querySelector<HTMLSelectElement>('.ingredient-row__cat')?.value || DEFAULT_CATEGORY_NAME;
    if (name) ingredients.push({ name, quantity, category });
  });

  // Nur mitschicken, wenn der Nutzer das Bild angefasst hat: ein fehlendes Feld
  // laesst das gespeicherte stehen (#1059).
  const bildStand = panel._bildStand?.();
  const bildFeld = bildStand === undefined ? {} : { image_data: bildStand };

  saveBtn.disabled = true;
  const owner = recipesMod._container;

  try {
    let createdId: number | null = null;
    if (mode === 'create') {
      const res = await api.post('/recipes', { title, notes, preparation, recipe_url, meal_types, servings, ingredients, ...nutrition, ...bildFeld });
      state.recipes.push(res.data);
      createdId = res.data?.id ?? null;
    } else {
      const res = await api.put(`/recipes/${recipe!.id}`, { title, notes, preparation, recipe_url, meal_types, servings, ingredients, ...nutrition, ...bildFeld });
      // Neue Portionen: die Wahl des Steppers beginnt wieder bei der gespeicherten Zahl.
      state.servingsChoice.delete(recipe!.id);
      const idx = state.recipes.findIndex((r) => r.id === recipe!.id);
      if (idx >= 0) state.recipes[idx] = res.data;
    }

    // Nur diesen Dialog: einen inzwischen geoeffneten anderen laesst die
    // spaete Antwort stehen (#1997).
    dialog.close({ force: true });
    renderRecipeList({ repaint: true });
    // In der Spalte steht das neue Rezept gleich rechts - wie eine neue Notiz
    // in Notizen. Darunter bleibt die Liste, wie sie war.
    if (createdId != null) selectOwnRecipe(createdId);
    showToast(mode === 'create' ? t('recipes.created') : t('recipes.updated'), 'success');
  } catch (err) {
    saveBtn.disabled = false;
    reportError(err, { owner, dialog, recipeId: mode === 'create' ? null : recipe!.id });
  }
}
