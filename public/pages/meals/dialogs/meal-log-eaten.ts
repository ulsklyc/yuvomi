/**
 * Dialog to log a planned meal with a recipe as eaten, per person (#1328).
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { html, nothing } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import { openModal as openSharedModal, beginModalOpen } from '/components/modal/index.ts';
import { reportFieldError } from '/components/form-feedback.ts';
import { renderAvatarStack } from '/components/user-multi-select.ts';
import { parseAmountInput } from '/utils/money.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { mayLogMeal } from '../access.ts';
import { mealsState, state } from '../state.ts';
import type { DialogHandle } from '/components/modal/index.ts';
import type { Meal, Recipe } from '../types.ts';

type PersonChoice = { id: number; display_name: string; avatar_color?: string | null; avatar_data?: string | null };
type IntakeEntry = { id: number; user_id: number; consumed_at: string; source_recipe_id?: number | null };

/**
 * Loads the people this session may log for: the signed-in user and anyone
 * covered by a caregiver grant. Unauthorized household members are omitted
 * rather than rendered disabled; the server enforces 403 independently.
 */
async function loadLogContext(meal: Meal, meId: number | null, meName: string | null) {
  const [membersRes, careRes, loggedRes] = await Promise.allSettled([
    state.members.length ? Promise.resolve({ data: state.members }) : api.get('/family/members'),
    api.get('/health/caregivers/me'),
    api.get(`/health/nutrition/entries?from=${encodeURIComponent(meal.date)}&to=${encodeURIComponent(meal.date)}&source_recipe_id=${encodeURIComponent(String(meal.recipe_id))}`),
  ]);
  const members = membersRes.status === 'fulfilled' && Array.isArray(membersRes.value?.data)
    ? membersRes.value.data as PersonChoice[]
    : null;
  const care = careRes.status === 'fulfilled' && Array.isArray(careRes.value?.data)
    ? careRes.value.data as number[]
    : null;
  const loadFailed = care === null || (members === null && care.length > 0);
  const mine = new Set<number>([...(care ?? []), ...(meId == null ? [] : [meId])]);
  const seen = new Set<number>();
  const people: PersonChoice[] = [];
  if (members) {
    for (const m of members) {
      if (!mine.has(m.id) || seen.has(m.id)) continue;
      if (loadFailed && m.id !== meId) continue;
      seen.add(m.id);
      people.push({
        id: m.id,
        display_name: m.display_name || t('recipes.logPersonSelf'),
        avatar_color: m.avatar_color ?? null,
        avatar_data: m.avatar_data ?? null,
      });
    }
  }
  if (meId != null && !seen.has(meId)) {
    people.push({ id: meId, display_name: meName || t('recipes.logPersonSelf') });
  }
  people.sort((a, b) => Number(b.id === meId) - Number(a.id === meId));

  const loggedCounts = new Map<number, number>();
  if (loggedRes.status === 'fulfilled' && Array.isArray(loggedRes.value?.data)) {
    for (const entry of loggedRes.value.data as IntakeEntry[]) {
      loggedCounts.set(entry.user_id, (loggedCounts.get(entry.user_id) ?? 0) + 1);
    }
  }
  return { people, loadFailed, loggedCounts };
}

const needsServings = (recipe: Recipe) => (recipe.source === 'native' || !recipe.source
  ? t('recipes.logNeedsServings')
  : t('recipes.logNeedsServingsSource', { provider: t(recipe.source === 'tandoor' ? 'recipes.sourceTandoor' : 'recipes.sourceMealie') }));

export async function openMealLogEatenModal(meal: Meal, recipe: Recipe) {
  if (!mayLogMeal(meal, recipe)) return;
  if (!recipe.servings) {
    showToast(needsServings(recipe), 'warning');
    return;
  }
  const owner = mealsState._container;
  const meId = mealsState._userId;
  const meName = mealsState._userName;
  const wish = beginModalOpen();
  const { people, loadFailed, loggedCounts } = await loadLogContext(meal, meId, meName);
  if (wish.aborted || (owner && !owner.isConnected)) return;

  const dialog: DialogHandle = openSharedModal({
    title: t('recipes.logTitle', { name: meal.title }),
    size: 'sm',
    mount: (body: HTMLElement) => draw(body, html`
      <p class="meal-log-date">${t('meals.dateLabel')}: <strong>${dateText(meal.date, { weekday: true })}</strong></p>
      ${loadFailed ? html`<p class="form-hint form-hint--warning" id="meal-log-person-error" role="alert">${t('recipes.logPeopleLoadError')}</p>` : nothing}
      <div class="form-group">
        <span class="form-label">${t('meals.logWhoAte')}</span>
        <div class="meal-log-people">
          ${people.map((person) => {
            const count = loggedCounts.get(person.id) ?? 0;
            const isSelf = meId != null && person.id === meId;
            return html`
              <div class="meal-log-person${isSelf ? ' is-selected' : ''}" data-log-row="${person.id}">
                <label class="user-ms__option meal-log-person__check">
                  <input type="checkbox" class="user-ms__checkbox" data-log-person-id="${person.id}" ?checked=${isSelf}>
                  <span class="meal-log-person__box" aria-hidden="true"><i data-lucide="check" class="icon-xs"></i></span>
                  <span aria-hidden="true">${foreign(renderAvatarStack([{ id: person.id, display_name: person.display_name, color: person.avatar_color, avatar_data: person.avatar_data }], { size: 28, maxVisible: 1 }))}</span>
                  <span class="meal-log-person__text">
                    <span class="user-ms__name meal-log-person__name">${person.display_name}</span>
                    ${count > 0 ? html`<span class="meal-log-person__status">${t('meals.logAlreadyLoggedCount', { count })}</span>` : nothing}
                  </span>
                </label>
                <div class="meal-log-person__portions">
                  <label class="sr-only" for="meal-log-portions-${person.id}">${t('recipes.logPortionsLabel')} (${person.display_name})</label>
                  <input class="form-input" id="meal-log-portions-${person.id}" data-log-portions="${person.id}" type="text" inputmode="decimal" autocomplete="off" value="1">
                </div>
              </div>
            `;
          })}
        </div>
      </div>
      <div class="modal-panel__footer modal-panel__footer--plain">
        <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
        <button type="button" class="btn btn--primary" id="meal-log-confirm" aria-describedby=${loadFailed ? 'meal-log-person-error' : nothing}>${t('common.apply')}</button>
      </div>
    `),
    onSave(panel) {
      if (window.lucide?.createIcons) window.lucide.createIcons({ el: panel });
      panel.addEventListener('change', (e: Event) => {
        const target = e.target as HTMLInputElement | null;
        if (!target?.matches?.('input[type="checkbox"][data-log-person-id]')) return;
        const row = target.closest('.meal-log-person');
        if (row) row.classList.toggle('is-selected', target.checked);
      });
      panel.querySelector('#meal-log-confirm')?.addEventListener('click', async (e: Event) => {
        const confirmBtn = e.currentTarget as HTMLButtonElement;
        if (confirmBtn.disabled) return;
        const checkboxes = [...panel.querySelectorAll('input[type="checkbox"][data-log-person-id]')] as HTMLInputElement[];
        const selected: { user_id?: number; portions: number }[] = [];
        for (const box of checkboxes) {
          if (!box.checked) continue;
          const personId = Number(box.dataset.logPersonId);
          const portionsField = panel.querySelector(`input[data-log-portions="${personId}"]`) as HTMLInputElement | null;
          const portions = portionsField ? parseAmountInput(portionsField.value) : null;
          if (portions === null || !(portions >= 0.01 && portions <= 99)) {
            if (portionsField) reportFieldError(portionsField, t('recipes.logPortionsInvalid'));
            return;
          }
          selected.push(personId && personId !== meId ? { user_id: personId, portions } : { portions });
        }
        if (!selected.length) {
          showToast(t('meals.logSelectPerson'), 'warning');
          return;
        }
        if (!mayLogMeal(meal, recipe)) return;
        confirmBtn.disabled = true;
        try {
          await api.post('/health/nutrition/entries/from-meal', {
            meal_id: meal.id,
            entries: selected,
          });
          dialog.close({ force: true });
          showToast(t('recipes.logSuccess', { name: meal.title }), 'success');
        } catch (err) {
          confirmBtn.disabled = false;
          if (recipe.source && recipe.source !== 'native' && (err as { data?: { reason?: string } }).data?.reason === 'health_nutrition_recipe_no_servings') {
            showToast(needsServings(recipe), 'danger');
            return;
          }
          showToast(errorSentence(err), 'danger');
        }
      });
    },
  });
}
