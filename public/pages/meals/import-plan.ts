/**
 * Importing the shown week from Mealie (#1411): the menu entry and the run.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { errorSentence } from '/utils/friendly-error.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { feedbackScope, showToast } from '/utils/toast-show.ts';
import { state, mealsHooks } from './state.ts';
import { addDays } from './common.ts';
import { readOnly } from './access.ts';
import { loadWeek } from './data.ts';

interface ImportResult {
  data: unknown[];
  skipped: { occupied: number; unsupported: number; hidden: number; weekly: number; empty: number };
  unlinked: number;
}

/** Long enough to read a few short sentences. */
const RESULT_TOAST_MS = 8000;

/** What came in, and what did not and why; a part that is zero is left out. */
function resultText({ data, skipped, unlinked }: ImportResult): string {
  const parts = [
    data.length ? t('meals.randomizeSuccess', { count: data.length }) : '',
    skipped.occupied ? t('meals.importPlanOccupied', { number: skipped.occupied }) : '',
    skipped.unsupported ? t('meals.importPlanUnsupported', { number: skipped.unsupported }) : '',
    skipped.hidden ? t('meals.importPlanHidden', { number: skipped.hidden }) : '',
    skipped.weekly ? t('meals.importPlanWeekly', { number: skipped.weekly }) : '',
    unlinked ? t('meals.importPlanUnlinked', { number: unlinked }) : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' ') : t('meals.importPlanNone');
}

/**
 * The import may have mirrored recipes the page does not know yet; without them
 * the meal dialog has no option for the link and would save the meal without it.
 */
async function reloadRecipes() {
  const res = await api.get('/recipes');
  state.recipes = res.data;
  mealsHooks.renderRecipeSidebar!();
}

async function runImport(entry: HTMLButtonElement) {
  if (readOnly() || entry.disabled) return;
  const week = state.currentWeek!;
  const scope = feedbackScope();
  // The run refreshes the recipes first and can take a while: the entry waits,
  // and a second tap does not start a second one.
  entry.disabled = true;
  try {
    const res: ImportResult = await api.post('/meals/import-plan', { from: week, to: addDays(week, 6) });
    if (res.data.length && entry.isConnected) await reloadAfterSave(reloadRecipes);
    // Only the week that was imported is drawn again: whoever moved on keeps theirs.
    if (res.data.length && state.currentWeek === week) {
      await reloadAfterSave(() => loadWeek(week));
      if (state.currentWeek === week) mealsHooks.renderWeekGrid!();
    }
    showToast(resultText(res), res.data.length ? 'success' : 'info', RESULT_TOAST_MS, null, { scope });
  } catch (err) {
    showToast(errorSentence(err), 'danger');
  } finally {
    entry.disabled = false;
  }
}

/**
 * Shows the entry once an active Mealie connection is known. It starts hidden:
 * most households have none, and an entry that only answers with an error is
 * worse than one that appears a moment later.
 */
export async function wireImportPlan(container: HTMLElement) {
  const entry = container.querySelector<HTMLButtonElement>('[data-action="import-plan"]');
  if (!entry) return;
  entry.addEventListener('click', () => runImport(entry));
  try {
    const res = await api.get('/recipe-providers/status');
    const accounts: { provider: string; enabled: boolean }[] = Array.isArray(res?.data) ? res.data : [];
    entry.hidden = !accounts.some((account) => account.provider === 'mealie' && account.enabled);
  } catch (err) {
    console.warn('[Meals] the Mealie connection could not be read:', err);
  }
}
