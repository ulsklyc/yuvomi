/**
 * The dialog that fills the week at random.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { api } from '/api.js';
import { openModal as openSharedModal, captureModalContext } from '/components/modal/index.ts';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { state, mealsHooks } from '../state.ts';
import { readOnly } from '../access.ts';
import { loadWeek } from '../data.ts';
import { buildRandomMealAssignments } from '../plan-model.ts';
import { closeModal } from './meal-save.ts';

export function openRandomizeModal() {
  if (readOnly()) return;
  openSharedModal({
    title: t('meals.randomizeTitle'),
    size: 'sm',
    mount(body: HTMLElement) {
      draw(body, html`
      <div class="meal-randomize-modal">
        ${foreign(formSwitchRowHtml({ label: t('meals.randomizeReplaceExisting'), attrs: { id: 'meal-randomize-replace' } }))}
        <!-- Vorschau statt Blindflug: der Lauf füllt bis zu 28 Slots und kann
             eine ganze geplante Woche überschreiben. Vorher nannte der Dialog
             weder das eine noch das andere (Critique 2026-07-29). -->
        <p class="meal-randomize-modal__preview" id="meal-randomize-preview" aria-live="polite"></p>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--secondary" id="meal-randomize-cancel">${t('common.cancel')}</button>
          <button class="btn btn--primary" id="meal-randomize-run">${t('meals.randomizePlan')}</button>
        </div>
      </div>`);
    },
    onSave(panel) {
      const replaceBox = panel.querySelector('#meal-randomize-replace');
      const preview = panel.querySelector('#meal-randomize-preview');
      const runBtn = panel.querySelector('#meal-randomize-run');

      // Rein clientseitig: buildRandomMealAssignments rechnet auf dem bereits
      // geladenen Wochen- und Rezeptbestand, kostet also keinen Roundtrip.
      const updatePreview = () => {
        const plan = buildRandomMealAssignments({
          weekStart: state.currentWeek!,
          visibleMealTypes: state.visibleMealTypes,
          meals: state.meals,
          recipes: state.recipes,
          replaceExisting: Boolean(replaceBox?.checked),
        });
        const fill = plan.assignments.length;
        const overwrite = plan.deleteMealIds?.length ?? 0;

        if (!fill) {
          preview.textContent = plan.reason === 'week_full'
            ? t('meals.randomizeWeekFull')
            : t('meals.randomizeNoRecipes');
          runBtn.disabled = true;
          return;
        }
        runBtn.disabled = false;
        preview.textContent = overwrite > 0
          ? `${t('meals.randomizePreview', { count: fill })} ${t('meals.randomizePreviewReplace', { count: overwrite })}`
          : t('meals.randomizePreview', { count: fill });
      };

      replaceBox?.addEventListener('change', updatePreview);
      updatePreview();

      panel.querySelector('#meal-randomize-cancel')?.addEventListener('click', closeModal);
      runBtn?.addEventListener('click', () => runRandomize(panel));
    },
  });
}

export async function runRandomize(panel: HTMLElement) {
  if (readOnly()) return;
  const replaceExisting = Boolean(panel.querySelector<HTMLInputElement>('#meal-randomize-replace')?.checked);
  const runBtn = panel.querySelector<HTMLButtonElement>('#meal-randomize-run')!;
  const plan = buildRandomMealAssignments({
    weekStart: state.currentWeek!,
    visibleMealTypes: state.visibleMealTypes,
    meals: state.meals,
    recipes: state.recipes,
    replaceExisting,
  });

  if (!plan.assignments.length) {
    showToast(
      plan.reason === 'week_full' ? t('meals.randomizeWeekFull') : t('meals.randomizeNoRecipes'),
      'info'
    );
    return;
  }

  runBtn.disabled = true;
  // Nur diesen Dialog schliessen, nicht einen, der waehrend der Anfrage
  // aufgegangen ist (#1997).
  const dialog = captureModalContext();
  try {
    await api.post('/meals/apply-plan', { assignments: plan.assignments.map((assignment) => assignment.payload), replace_existing: replaceExisting });
    await reloadAfterSave(() => loadWeek(state.currentWeek!));
    closeModal({ force: true, context: dialog });
    mealsHooks.renderWeekGrid!();
    showToast(t('meals.randomizeSuccess', { count: plan.assignments.length }), 'success');
  } catch (err) {
    runBtn.disabled = false;
    showToast(errorSentence(err), 'danger');
  }
}
