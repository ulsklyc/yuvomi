/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { api } from '/api.js';
import { t, formatDateInput, isDateInputValid, parseDateInput } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { html } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import { openModal as openSharedModal } from '/components/modal/index.ts';
import { reportFieldError } from '/components/form-feedback.ts';
import { normalizeRecipeMealTypes, RECIPE_MEAL_TYPE_KEYS } from '/shared/recipe-meal-types.ts';
import { mealPayloadFromRecipe } from '/utils/recipe-to-meal.ts';
import { scaledIngredients } from '/utils/scale-quantity.ts';
import { todayKey } from '/shared/date.ts';
import '/components/datepicker/index.ts';
import { mayPlanRecipe } from '../access.ts';
import { mealTypeOptions } from '../data.ts';
import { chosenFactor, recipesMod } from '../state.ts';
import { reportError } from '../errors.ts';
import type { DialogHandle } from '/components/modal/index.ts';
import type { Recipe } from '../types.ts';
import { showToast } from '/utils/toast-show.ts';

// --------------------------------------------------------
// Zutaten → Einkaufsliste
// --------------------------------------------------------

/**
 * Übernimmt die Zutaten eines Rezepts auf eine Einkaufsliste. Bei genau einer
 * Liste ohne Rückfrage, sonst über die geteilte Auswahl - dasselbe Muster wie
 * transferMeal() im Essensplan, damit sich der Weg in beiden Modulen gleich
 * anfühlt. Der Server überspringt Zutaten, die schon unabgehakt auf der Liste
 * liegen; die Rückmeldung nennt beide Zahlen.
 */
/**
 * Rezept in den Essensplan übernehmen: fragt „Für wann?" hier und legt die
 * Mahlzeit direkt an.
 *
 * Vorher navigierte dieser Weg auf `/meals?recipe=<id>`, wo ein Formular mit 27
 * Feldern aufging - Titel „Mahlzeit hinzufügen" ohne das Rezept zu nennen, das
 * Datumsfeld leer, 42 % des Dialogs unter der Sichtkante. Nach Escape blieb
 * `?recipe=` in der URL und ein Reload öffnete das Formular erneut, beliebig oft
 * (Critique 2026-07-29). Als einziger der fünf Transfers folgte er nicht dem
 * Muster der anderen.
 *
 * Jetzt zwei Entscheidungen statt neun Feldern, kein Seitenwechsel, und der
 * Query-Parameter existiert nicht mehr - der Zombie ist damit strukturell weg,
 * nicht per `replaceState` kaschiert. Details lassen sich danach im Essensplan
 * bearbeiten, wie bei jeder anderen Mahlzeit.
 */
export async function planRecipe(recipe: Recipe, btn: HTMLButtonElement | null) {
  if (!mayPlanRecipe()) return;
  const declared = normalizeRecipeMealTypes(recipe.meal_types as string | string[] | null | undefined);
  // Erklärt das Rezept keine Mahlzeit, stehen hier trotzdem alle zur Wahl: Der
  // leere Zustand hält es aus der Zufallsauswahl heraus (#750), nicht aus dem
  // Menüplan. Ohne diesen Rückgriff bliebe das Auswahlfeld leer und der Dialog
  // hätte nichts anzubieten, was der Nutzer bestätigen könnte.
  const types = declared.length ? declared : RECIPE_MEAL_TYPE_KEYS.slice();
  // Vorauswahl: erklärt das Rezept genau einen Typ, ist die Sache klar. Erklärt
  // es mehrere - was der Default ist, wenn niemand etwas gesetzt hat -, dann
  // stand bisher „Frühstück" da, weil es in der Liste zuerst kommt: der Dialog
  // schlug für ein Curry das Frühstück vor (Critique 2026-07-30). Ohne Signal
  // vom Rezept ist das Abendessen die ehrlichere Annahme, es ist die Mahlzeit,
  // die Haushalte am häufigsten planen.
  const vorauswahl = types.length === 1 ? types[0] : (types.includes('dinner') ? 'dinner' : types[0]);
  const typeOpts = mealTypeOptions()
    .filter(({ key }) => types.includes(key))
    .map(({ key, label }) => html`<option value="${key}" ?selected=${key === vorauswahl}>${label}</option>`);

  const today = todayKey();

  const dialog: DialogHandle = openSharedModal({
    title: t('recipes.planTitle', { name: recipe.title }),
    size: 'sm',
    // „Übernehmen", nicht die Wiederholung des Auslöser-Labels: die drei
    // anderen Transfer-Dialoge bestätigen genauso, und der Dialogtitel
    // nennt Rezept und Ziel bereits (Critique 2026-07-30).
    mount: (body: HTMLElement) => draw(body, html`
      <div class="form-group">
        <label class="form-label" for="plan-date">${t('meals.dateLabel')}</label>
        <yuvomi-datepicker type="date" id="plan-date" value="${formatDateInput(today)}"></yuvomi-datepicker>
      </div>
      <div class="form-group">
        <label class="form-label" for="plan-type">${t('meals.mealTypeLabel')}</label>
        <select class="form-input" id="plan-type">${typeOpts}</select>
      </div>
      <div class="modal-panel__footer modal-panel__footer--plain">
        <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
        <button type="button" class="btn btn--primary" id="plan-confirm">${t('common.apply')}</button>
      </div>`),
    onSave(panel) {
      panel.querySelector('#plan-confirm').addEventListener('click', async (e: Event) => {
        const confirmBtn = e.currentTarget as HTMLButtonElement;
        const dateField = panel.querySelector('#plan-date');
        if (!isDateInputValid(dateField.value)) {
          reportFieldError(dateField, t('calendar.invalidDate'));
          return;
        }
        const date = parseDateInput(dateField.value);
        const mealType = panel.querySelector('#plan-type').value;

        if (!mayPlanRecipe()) return;
        confirmBtn.disabled = true;
        const owner = recipesMod._container;
        try {
          // Mit den gewaehlten Portionen (R24, E12): die Mahlzeit traegt die
          // umgerechneten Mengen als ihre eigenen Zutaten.
          const factor = chosenFactor(recipe);
          const source = factor === 1 ? recipe : { ...recipe, ingredients: scaledIngredients(recipe.ingredients, factor) };
          await api.post('/meals', mealPayloadFromRecipe(source, date, mealType));
          dialog.close({ force: true });
          showToast(
            t('recipes.planSuccess', { name: recipe.title, date: dateText(date, { weekday: true }) }),
            'success',
          );
        } catch (err) {
          confirmBtn.disabled = false;
          reportError(err, { owner, dialog, recipeId: recipe.id });
        }
      });
    },
  });

  if (btn) btn.blur();
}
