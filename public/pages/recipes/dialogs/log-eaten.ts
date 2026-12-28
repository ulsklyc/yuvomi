/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { api } from '/api.js';
import { t, formatDateInput, parseDateInput } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import { openModal as openSharedModal, beginModalOpen } from '/components/modal/index.ts';
import { reportFieldError } from '/components/form-feedback.ts';
import { normalizeRecipeMealTypes } from '/shared/recipe-meal-types.ts';
import { nowDateTimeValue } from '/shared/timezone.ts';
import '/components/datepicker/index.ts';
import { parseAmountInput } from '/utils/money.ts';
import { mayLogRecipe } from '../access.ts';
import { mealTypeOptions } from '../data.ts';
import { recipesMod } from '../state.ts';
import { reportError } from '../errors.ts';
import type { DialogHandle } from '/components/modal/index.ts';
import type { Recipe } from '../types.ts';
import { showToast } from '/utils/toast-show.ts';

/**
 * Die Personen, fuer die diese Sitzung eintragen darf: ich selbst und wen ich
 * betreue. Ohne Auskunft bleibt nur "ich" - der Server urteilt ohnehin.
 */
async function loadPeople(meId: number | null): Promise<Array<{ id: number; display_name: string }>> {
  try {
    const [members, care] = await Promise.all([api.get('/family/members'), api.get('/health/caregivers/me')]);
    const mine = new Set<number>([...(care?.data ?? []), ...(meId == null ? [] : [meId])]);
    const people = (members?.data ?? []).filter((m: { id: number }) => mine.has(m.id));
    // Ich stehe vorn: die Vorauswahl ist immer die eigene Person.
    return people.sort((a: { id: number }, b: { id: number }) => Number(b.id === meId) - Number(a.id === meId));
  } catch {
    return [];
  }
}

/**
 * "Als gegessen erfassen" (#1327): wie viele Portionen, fuer wen, an welchem
 * Tag zu welcher Mahlzeit. Gerechnet wird auf dem Server
 * (POST /health/nutrition/entries/from-recipe), der die Zahlen in das Tagebuch
 * KOPIERT.
 */
export async function logRecipe(recipe: Recipe, btn: HTMLButtonElement | null) {
  if (!mayLogRecipe()) return;
  // Ohne Portionenzahl wird gefragt, nichts angenommen.
  if (!recipe.servings) {
    // Ein gespiegeltes Rezept laesst sich hier nicht bearbeiten: der Weg fuehrt zur Quelle (#1329).
    showToast(recipe.source === 'native'
      ? t('recipes.logNeedsServings')
      : t('recipes.logNeedsServingsSource', { provider: t(recipe.source === 'tandoor' ? 'recipes.sourceTandoor' : 'recipes.sourceMealie') }), 'warning');
    return;
  }
  const owner = recipesMod._container;
  // VOR der Anfrage: wer inzwischen etwas anderes oeffnet, bekommt das (#1997).
  const wish = beginModalOpen();
  if (btn) btn.disabled = true;
  const people = await loadPeople(recipesMod._userId);
  if (btn) {
    btn.disabled = false;
    btn.blur();
  }
  if (wish.aborted) return;

  const declared = normalizeRecipeMealTypes(recipe.meal_types as string | string[] | null | undefined);
  // Dieselbe Vorauswahl wie beim Einplanen (planRecipe): ein erklaerter Typ
  // ist klar, sonst das Abendessen.
  const preselected = declared.length === 1 ? declared[0] : (!declared.length || declared.includes('dinner') ? 'dinner' : declared[0]);
  const today = nowDateTimeValue().slice(0, 10);

  const dialog: DialogHandle = openSharedModal({
    title: t('recipes.logTitle', { name: recipe.title }),
    size: 'sm',
    mount: (body: HTMLElement) => draw(body, html`
      <div class="form-group">
        <label class="form-label" for="log-portions">${t('recipes.logPortionsLabel')}</label>
        <input class="form-input" id="log-portions" type="text" inputmode="decimal" autocomplete="off" value="1">
      </div>
      ${people.length > 1 ? html`<div class="form-group">
        <label class="form-label" for="log-person">${t('recipes.logPersonLabel')}</label>
        <select class="form-input" id="log-person">${people.map((p) => html`<option value="${p.id}">${p.display_name}</option>`)}</select>
      </div>` : nothing}
      <div class="form-group">
        <label class="form-label" for="log-date">${t('meals.dateLabel')}</label>
        <yuvomi-datepicker type="date" id="log-date" value="${formatDateInput(today)}"></yuvomi-datepicker>
      </div>
      <div class="form-group">
        <label class="form-label" for="log-type">${t('meals.mealTypeLabel')}</label>
        <select class="form-input" id="log-type">${mealTypeOptions().map(({ key, label }) => html`<option value="${key}" ?selected=${key === preselected}>${label}</option>`)}</select>
      </div>
      <div class="modal-panel__footer modal-panel__footer--plain">
        <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
        <button type="button" class="btn btn--primary" id="log-confirm">${t('common.apply')}</button>
      </div>`),
    onSave(panel) {
      panel.querySelector('#log-confirm').addEventListener('click', async (e: Event) => {
        const confirmBtn = e.currentTarget as HTMLButtonElement;
        // Ein Doppeltipp erfasst einmal.
        if (confirmBtn.disabled) return;
        const portionsField = panel.querySelector('#log-portions');
        const portions = parseAmountInput(portionsField.value);
        if (portions === null || !(portions >= 0.01 && portions <= 99)) {
          reportFieldError(portionsField, t('recipes.logPortionsInvalid'));
          return;
        }
        const dateField = panel.querySelector('#log-date');
        // Leer heisst hier auch unlesbar, und beides ist nicht "heute".
        const date = parseDateInput(dateField.value);
        if (!date) {
          reportFieldError(dateField, t('calendar.invalidDate'));
          return;
        }
        // Heute mit der Uhrzeit von jetzt, ein anderer Tag mittags: das
        // Tagebuch verlangt eine Zeit, gefragt wird nach Tag und Mahlzeit.
        const now = nowDateTimeValue();
        const consumed_at = now.startsWith(date) ? now : `${date}T12:00`;
        const person = Number(panel.querySelector('#log-person')?.value) || null;

        if (!mayLogRecipe()) return;
        confirmBtn.disabled = true;
        try {
          await api.post('/health/nutrition/entries/from-recipe', {
            recipe_id: recipe.id,
            portions,
            consumed_at,
            meal_type: panel.querySelector('#log-type').value,
            ...(person && person !== recipesMod._userId ? { user_id: person } : {}),
          });
          dialog.close({ force: true });
          showToast(t('recipes.logSuccess', { name: recipe.title }), 'success');
        } catch (err) {
          confirmBtn.disabled = false;
          reportError(err, { owner, dialog, recipeId: recipe.id });
        }
      });
    },
  });
}
