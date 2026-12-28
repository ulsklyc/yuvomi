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
import { reportError, stillShown } from '../errors.ts';
import type { DialogHandle } from '/components/modal/index.ts';
import type { Recipe } from '../types.ts';
import { showToast } from '/utils/toast-show.ts';

type PersonChoice = { id: number; display_name: string };

/**
 * Die Personen, fuer die diese Sitzung eintragen darf: ich selbst und wen ich
 * betreue. Fehlt die eigene Person in /family/members, wird sie ergaenzt.
 * Fehlt eine Auskunft, die jemanden nennen koennte, wird das gemeldet und nur "ich" bleibt
 * (keine fremden Personen raten, keine IDs ohne Namen).
 */
async function loadPeople(meId: number | null, meName: string | null): Promise<{ people: PersonChoice[]; loadFailed: boolean }> {
  const [membersRes, careRes] = await Promise.allSettled([
    api.get('/family/members'),
    api.get('/health/caregivers/me'),
  ]);
  const members = membersRes.status === 'fulfilled' && Array.isArray(membersRes.value?.data)
    ? membersRes.value.data as PersonChoice[]
    : null;
  const care = careRes.status === 'fulfilled' && Array.isArray(careRes.value?.data)
    ? careRes.value.data as number[]
    : null;
  // Ohne Betreute fehlt niemand: dann ist auch ohne die Mitgliederliste nichts zu melden.
  const loadFailed = care === null || (members === null && care.length > 0);
  const mine = new Set<number>([...(care ?? []), ...(meId == null ? [] : [meId])]);
  const seen = new Set<number>();
  const people: PersonChoice[] = [];
  if (members) {
    for (const m of members) {
      if (!mine.has(m.id) || seen.has(m.id)) continue;
      if (loadFailed && m.id !== meId) continue;
      seen.add(m.id);
      people.push(m);
    }
  }
  if (meId != null && !seen.has(meId)) {
    people.push({ id: meId, display_name: meName || t('recipes.logPersonSelf') });
  }
  // Ich stehe vorn: die Vorauswahl ist immer die eigene Person.
  people.sort((a, b) => Number(b.id === meId) - Number(a.id === meId));
  return { people, loadFailed };
}

/** Ein gespiegeltes Rezept laesst sich hier nicht bearbeiten: der Weg fuehrt zur Quelle (#1329). */
const needsServings = (recipe: Recipe) => (recipe.source === 'native'
  ? t('recipes.logNeedsServings')
  : t('recipes.logNeedsServingsSource', { provider: t(recipe.source === 'tandoor' ? 'recipes.sourceTandoor' : 'recipes.sourceMealie') }));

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
    showToast(needsServings(recipe), 'warning');
    return;
  }
  const owner = recipesMod._container;
  const meId = recipesMod._userId;
  const meName = recipesMod._userName;
  // VOR der Anfrage: wer inzwischen etwas anderes oeffnet, bekommt das (#1997).
  const wish = beginModalOpen();
  if (btn) btn.disabled = true;
  const { people, loadFailed } = await loadPeople(meId, meName);
  if (btn) {
    btn.disabled = false;
    if (btn.isConnected !== false) btn.blur();
  }
  if (wish.aborted || !stillShown(owner)) return;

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
      ${loadFailed ? html`<div class="form-group">
        <span class="form-label">${t('recipes.logPersonLabel')}</span>
        <p class="form-hint form-hint--warning" id="log-person-error" role="alert">${t('recipes.logPeopleLoadError')}</p>
      </div>` : people.length > 1 ? html`<div class="form-group">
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
        <button type="button" class="btn btn--primary" id="log-confirm" aria-describedby=${loadFailed ? 'log-person-error' : nothing}>${t('common.apply')}</button>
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
            ...(person && person !== meId ? { user_id: person } : {}),
          });
          dialog.close({ force: true });
          showToast(t('recipes.logSuccess', { name: recipe.title }), 'success');
        } catch (err) {
          confirmBtn.disabled = false;
          // Die Quelle hat die Portionen gestrichen, waehrend der Dialog offen war.
          if (recipe.source !== 'native' && (err as { data?: { reason?: string } }).data?.reason === 'health_nutrition_recipe_no_servings') {
            showToast(needsServings(recipe), 'danger');
            return;
          }
          reportError(err, { owner, dialog, recipeId: recipe.id });
        }
      });
    },
  });
}
