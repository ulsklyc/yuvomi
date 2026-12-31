/**
 * The dialog to add or edit a meal.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { api } from '/api.js';
import { openModal as openSharedModal, selectModal, askOverModal, captureModalContext } from '/components/modal/index.ts';
import { wireBlurValidation, reportFieldError } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { DEFAULT_CATEGORY_NAME } from '/utils/shopping-categories.ts';
import { announceTransfer, transferMessage, nothingTransferredMessage, mountMissingShoppingList, mayTransferMealToShopping } from '/utils/kitchen-transfer.ts';
import { ingredientRowHTML, numberIngredientRows } from '/utils/ingredient-row.ts';
import { scaleQuantityText } from '/utils/scale-quantity.ts';
import { servingsStepperHtml, wireServingsSteppers } from '/utils/servings-stepper.ts';
import { mayWritePath } from '/utils/module-access.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { state, mealsHooks } from '../state.ts';
import { mealCategories } from '../common.ts';
import { readOnly } from '../access.ts';
import { loadWeek } from '../data.ts';
import { deleteMeal, mealDeleteScopeQuestion } from '../meal-actions.ts';
import { wireMealTitleCombobox } from './meal-title-combobox.ts';
import { refreshCookPicker, showCookForScope, wireCookPicker } from './meal-cook.ts';
import { wireMealReminder } from './meal-reminder.ts';
import { mealFormMarkup, recipeIngredientsOf, recipeIngredientsToRows, wireMealTypeChips } from './meal-form.ts';
import { closeModal, collectModalIngredients, saveModal } from './meal-save.ts';
import { wireMealTimeFields } from './meal-time.ts';
import { openMealReadModal } from './meal-read.ts';
import type { MealIngredient, MealModalOptions, Recipe } from '../types.ts';

/** The own ingredient rows of the dialog: a new row from the button, removal from the row. */
function wireIngredientRows(ingList: HTMLElement, addIngBtn: HTMLElement) {
  numberIngredientRows(ingList);
  addIngBtn.addEventListener('click', () => {
    const tmp  = document.createElement('div');
    tmp.insertAdjacentHTML('beforeend', ingredientRowHTML({ categories: mealCategories() }));
    const row = tmp.firstElementChild;
    ingList.appendChild(row!);
    numberIngredientRows(ingList);
    if (window.lucide) lucide.createIcons({ el: ingList });
    row!.querySelector('input')!.focus();
  });

  ingList.addEventListener('click', (e: MouseEvent) => {
    const btn = (e.target as Element).closest('[data-action="remove-ingredient"]');
    if (!btn) return;
    btn.closest('.ingredient-row')!.remove();
    numberIngredientRows(ingList);
  });
}

function initialModalState(opts: MealModalOptions) {
  return {
    ...opts,
    cookTouched: false,
    initialReminder: null,
  };
}

export function openMealModal(opts: MealModalOptions) {
  // Der Riegel steht VOR jeder Vorbereitung, und er steht HIER, weil FAB,
  // Tagesknopf, leerer Platz, Leerzustand, Rezept-Spalte und Karte alle diesen
  // Weg nehmen: bei `read` geht fuer eine Mahlzeit die Leseansicht auf, und
  // Anlegen gibt es nicht. Den FAB blendet CSS aus
  // (html[data-module-readonly]) - ausgeblendet ist nicht unerreichbar.
  if (readOnly()) {
    if (opts?.mode === 'edit' && opts.meal) openMealReadModal(opts.meal);
    return;
  }
  state.modal = initialModalState(opts);
  const { mode, meal } = opts;
  const isEdit = mode === 'edit';

  // Scheiterte der Abruf der Mitglieder beim Laden der Seite, ist die Liste
  // leer und die Auswahl boete nur "Niemand" an. Ein Haushalt ohne Mitglieder
  // gibt es nicht - eine leere Liste heisst hier immer "nicht geladen". Der
  // Dialog geht sofort auf und bekommt seine Auswahl nachgereicht
  // (refreshCookPicker()); `state.members` bleibt die eine Buchfuehrung.
  const membersMissing = state.members.length === 0;

  const form = mealFormMarkup(opts);

  openSharedModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('meals.editMeal') : t('meals.addMealTitle'),
    mount(body: HTMLElement) {
      draw(body, form);
    },
    size: 'md',
    // Die Karte antippen holt am Finger keine Tastatur (R23, D13).
    initialFocus: isEdit ? 'edit' : 'first-field',
    onSave(panel) {
      wireMealTypeChips(panel);
      const showTimeForScope = wireMealTimeFields(panel, meal);
      // Zutaten
      const ingList   = panel.querySelector('#ingredient-list');
      const addIngBtn = panel.querySelector('#add-ingredient-btn');
      const recipeSelect = panel.querySelector('#modal-recipe-id');
      const servingsSlot = panel.querySelector('#modal-servings-slot');
      const saveAsRecipeBtn = panel.querySelector('#modal-save-as-recipe');
      let currentAppliedRecipe: Recipe | null = null;

      // Die Zeilen aus dem angewandten Rezept, umgerechnet mit dem Faktor des
      // Portionen-Steppers (R24, E12; vorher ein Zahlenfeld mit Schritt 0,1).
      const fillRowsFromRecipe = (recipe: Recipe, factor: number) => {
        ingList.replaceChildren();
        ingList.insertAdjacentHTML('beforeend', (recipe.ingredients || [])
          .map((ing: MealIngredient) => ingredientRowHTML({
            name: ing.name,
            quantity: scaleQuantityText(ing.quantity ?? '', factor),
            category: ing.category ?? DEFAULT_CATEGORY_NAME,
            categories: mealCategories(),
          }))
          .join(''));
        numberIngredientRows(ingList);
        if (window.lucide) lucide.createIcons({ el: ingList });
      };

      // Der Stepper steht nur, solange ein Rezept die Zeilen gefuellt hat -
      // sonst gaebe es nichts umzurechnen, und ein Feld ohne Wirkung waere
      // genau das, was das Faktorfeld war.
      const showServings = (recipe: Recipe | null | undefined) => {
        if (!servingsSlot) return;
        servingsSlot.replaceChildren();
        servingsSlot.hidden = !recipe;
        if (!recipe) return;
        servingsSlot.insertAdjacentHTML('beforeend', servingsStepperHtml({
          id: 'modal-servings',
          base: recipe.servings ?? null,
        }));
        if (window.lucide) lucide.createIcons({ el: servingsSlot });
      };
      if (servingsSlot) {
        wireServingsSteppers(servingsSlot, (_stepper: unknown, _value: unknown, factor: number) => {
          if (currentAppliedRecipe) fillRowsFromRecipe(currentAppliedRecipe, factor);
        });
      }

      const applyRecipe = (recipeId: string | number) => {
        const id = Number(recipeId);
        if (!id) {
          currentAppliedRecipe = null;
          showServings(null);
          return;
        }
        const recipe = state.recipes.find((r) => r.id === id);
        if (!recipe) return;

        currentAppliedRecipe = recipe;
        showServings(recipe);
        // Ein anderes Rezept fuellt die Zeilen selbst - die Leseliste weicht.
        recipeIngredientsToRows(panel);

        panel.querySelector('#modal-title').value = recipe.title || '';
        panel.querySelector('#modal-notes').value = recipe.notes || '';
        panel.querySelector('#modal-recipe-url').value = recipe.recipe_url || '';

        fillRowsFromRecipe(recipe, 1);
      };

      recipeSelect?.addEventListener('change', () => applyRecipe(recipeSelect.value));
      panel.querySelector('#meal-recipe-ingredients-edit')?.addEventListener('click', () => {
        // Aus dem Rezept: dessen Zutaten werden eigene Zeilen. Mit eigenen
        // Zutaten stehen die Zeilen schon im Markup und werden nur sichtbar.
        const fromRecipe = recipeIngredientsOf(meal);
        recipeIngredientsToRows(panel, fromRecipe.length ? fromRecipe : null);
        panel.querySelector('#ingredient-list .ingredient-row input')?.focus();
      });

      // Namensfeld als Combobox (Re-Kritik 2026-09-28, A4 P1-1): ein
      // Rezepttreffer geht denselben Weg wie die Rezeptauswahl darunter.
      const chooseRecipe = (id: number) => {
        if (recipeSelect) recipeSelect.value = String(id);
        applyRecipe(id);
      };
      wireMealTitleCombobox(panel, { onRecipe: chooseRecipe });
      // Aus der Rezept-Spalte geoeffnet: das Rezept ist schon gewaehlt, also
      // stehen Titel, Zutaten und Notizen gleich da.
      if (opts.recipeId) chooseRecipe(opts.recipeId);

      saveAsRecipeBtn?.addEventListener('click', async () => {
        // Die Rechte koennen sich aendern, waehrend der Dialog offen steht.
        if (!mayWritePath('/recipes')) return;
        const title = panel.querySelector('#modal-title').value.trim();
        if (!title) {
          reportFieldError(panel.querySelector('#modal-title'), t('common.nameRequired'));
          return;
        }

        const notes = panel.querySelector('#modal-notes').value.trim() || null;
        const recipe_url = panel.querySelector('#modal-recipe-url').value.trim() || null;
        const ingredients = collectModalIngredients(panel).map((ing) => ({
          name: ing.name,
          quantity: ing.quantity,
          category: ing.category,
        }));

        saveAsRecipeBtn.disabled = true;
        try {
          const created = await api.post('/recipes', { title, notes, recipe_url, ingredients });
          state.recipes.push(created.data);
          mealsHooks.renderRecipeSidebar!();

          if (recipeSelect) {
            const option = document.createElement('option');
            option.value = String(created.data.id);
            option.textContent = created.data.title;
            recipeSelect.appendChild(option);
            recipeSelect.value = String(created.data.id);
          }

          showToast(t('recipes.created'), 'success');
        } catch (err) {
          showToast(errorSentence(err), 'danger');
        } finally {
          saveAsRecipeBtn.disabled = false;
        }
      });

      wireIngredientRows(ingList, addIngBtn);

      // Einkaufslisten-Transfer. Ohne Liste steht hier statt des toten
      // Auswahlfelds die geteilte Antwort samt Ausweg - `beforeLeave` schließt
      // das Modal, sonst bliebe es über dem Einkaufs-Tab stehen.
      mountMissingShoppingList(
        panel.querySelector('#transfer-missing'),
        { beforeLeave: () => closeModal({ force: true }) },
      );

      panel.querySelector('#transfer-btn')?.addEventListener('click', async () => {
        const selectEl = panel.querySelector('#transfer-list-select');
        const listId   = parseInt(selectEl?.value, 10);
        if (!listId || !state.modal?.meal) return;
        // Zweite Linie hinter dem Markup (Regel 2 in utils/module-access.ts):
        // die Rechte koennen sich aendern, waehrend der Dialog offen steht.
        if (!mayTransferMealToShopping(state.modal.meal.id)) return;
        const btn = panel.querySelector('#transfer-btn');
        btn.disabled = true;
        const dialog = captureModalContext();
        try {
          const res = await api.post(`/meals/${state.modal.meal.id}/to-shopping-list`, { listId });
          if (res.data.transferred > 0 || res.data.updated > 0) {
            await reloadAfterSave(() => loadWeek(state.currentWeek!));
            // Nur diesen Dialog (#1997).
            closeModal({ force: true, context: dialog });
            mealsHooks.renderWeekGrid!();
            // Dieselbe Meldung, Standzeit und Rücknahme wie am Slot-Knopf: es ist
            // derselbe Transfer, nur ein anderer Auslöser.
            announceTransfer({
              message: transferMessage('meals.transferSuccess', {
                added: res.data.transferred,
                updated: res.data.updated ?? 0,
                skipped: res.data.skipped ?? 0, usual: res.data.usual_skipped ?? 0,
                list: state.lists.find((l) => l.id === listId)?.name ?? '',
              }),
              addedIds: res.data.added_ids ?? [],
              ingredientIds: res.data.ingredient_ids ?? [],
              updatedItems: res.data.updated_items ?? [],
              reopenedItems: res.data.reopened_items ?? [],
              onUndone: async () => {
                await loadWeek(state.currentWeek!);
                mealsHooks.renderWeekGrid!();
                refocusAfterRender();
              },
            });
          } else {
            // Alles stand schon auf der Liste (R23, D2): die Zutaten gelten
            // trotzdem als uebernommen, also zeichnet die Woche neu, und der
            // Dialog schliesst - es gibt nichts mehr zu tun.
            if (res.data.skipped > 0) {
              await reloadAfterSave(() => loadWeek(state.currentWeek!));
              closeModal({ force: true, context: dialog });
              mealsHooks.renderWeekGrid!();
            } else {
              btn.disabled = false;
            }
            showToast(nothingTransferredMessage({ skipped: res.data.skipped, usual: res.data.usual_skipped }), 'info');
          }
        } catch (err) {
          showToast(errorSentence(err), 'danger');
          btn.disabled = false;
        }
      });

      // Das Wiederholungs-Ende gehört zur Wiederholung, nicht zur Mahlzeit: es
      // zeigt sich nur, wenn die Serie überhaupt im Spiel ist - beim Anlegen mit
      // gesetztem Schalter, beim Bearbeiten im Serien-Umfang.
      const repeatUntilGroup = panel.querySelector('#modal-repeat-until-group');
      const repeatToggle     = panel.querySelector('#modal-repeat-weekly');
      const editScopeSelect  = panel.querySelector('#modal-edit-scope');

      repeatToggle?.addEventListener('change', () => {
        repeatUntilGroup.hidden = !repeatToggle.checked;
      });
      editScopeSelect?.addEventListener('change', () => {
        repeatUntilGroup.hidden = editScopeSelect.value !== 'series';
        showCookForScope(panel, meal);
        showTimeForScope();
      });

      wireCookPicker(panel);
      wireMealReminder(panel, isEdit ? meal : null, opts.date);
      if (membersMissing) refreshCookPicker(panel, isEdit ? meal : null).catch((err) => console.error('[Meals] refreshCookPicker Fehler:', err));

      panel.querySelector('#modal-cancel').addEventListener('click', closeModal);
      /* EIN ABGEBROCHENES SERIEN-LOESCHEN NAHM DEN EDITOR MIT (Codex an #1485):
       * der Knopf schloss den Dialog, bevor deleteMeal() nach dem Umfang
       * fragte - brach man dort ab, war nichts geloescht, aber Editor und
       * ungespeicherte Aenderungen waren weg. Die Frage steht jetzt ueber dem
       * geparkten Editor; zu geht er erst, wenn wirklich geloescht wird. */
      panel.querySelector('#modal-delete')?.addEventListener('click', async () => {
        // Die Frage parkt den Editor und gibt ihn zurueck: derselbe Dialog (#1997).
        const dialog = captureModalContext();
        let scope;
        if (meal!.recurrence_template_id) {
          scope = await askOverModal(() => selectModal(...mealDeleteScopeQuestion()));
          if (scope === null || scope === undefined) return;
        }
        closeModal({ force: true, context: dialog });
        deleteMeal(meal!.id, { scope });
      });
      panel.querySelector('#modal-save').addEventListener('click', () => saveModal(panel));
      // Pflichtfelder melden sich beim Verlassen inline (geteiltes Muster).
      wireBlurValidation(panel);
    },
  });
}
