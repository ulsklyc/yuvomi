/**
 * Closing and saving the meal dialog.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { api } from '/api.js';
import { closeModal as closeSharedModal, captureModalContext } from '/components/modal/index.ts';
import { reportFieldErrors } from '/components/form-feedback.ts';
import { t, parseDateInput, isDateInputValid } from '/i18n.js';
import { DEFAULT_CATEGORY_NAME } from '/utils/shopping-categories.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { state, mealsHooks } from '../state.ts';
import { readOnly } from '../access.ts';
import { loadWeek } from '../data.ts';
import { selectedCookId } from './meal-cook.ts';
import { readMealReminderForm, saveMealReminder } from './meal-reminder.ts';
import { readMealTime, storedMealTime } from './meal-time.ts';
import type { ModalContext } from '../types.ts';

/**
 * `context` (aus captureModalContext() VOR der Anfrage): nur DIESEN Dialog
 * schliessen (#1997). Ist inzwischen ein anderer offen, bleibt er stehen - und
 * mit ihm `state.modal`, das dann schon seine Absicht traegt: ein zweiter
 * Mahlzeit-Dialog stuende sonst ohne sie da, und sein Speichern liefe ins Leere.
 */
export function closeModal({ force = false, context = null }: { force?: boolean; context?: ModalContext | null } = {}) {
  const own = !context || context.isOpen();
  closeSharedModal({ force, context });
  if (own) state.modal = null;
}

export async function saveModal(overlay: HTMLElement) {
  // Zweite Linie hinter openMealModal(): die Rechte koennen sich aendern,
  // waehrend der Dialog offen steht.
  if (readOnly()) return;
  const saveBtn   = overlay.querySelector<HTMLButtonElement>('#modal-save')!;
  const dateRaw   = overlay.querySelector<HTMLInputElement>('#modal-date')!.value;
  const date      = parseDateInput(dateRaw);
  const meal_type = overlay.querySelector<HTMLSelectElement>('#modal-type')!.value;
  const title     = overlay.querySelector<HTMLInputElement>('#modal-title')!.value.trim();
  const notes     = overlay.querySelector<HTMLTextAreaElement>('#modal-notes')!.value.trim() || null;
  const recipe_url = overlay.querySelector<HTMLInputElement>('#modal-recipe-url')!.value.trim() || null;
  // Die Rezept-ID geht als Zahl raus (#2810): das <select> liefert Text, und
  // Ziffern-Text nimmt der Server nur noch als Altform an.
  const recipeIdRaw = overlay.querySelector<HTMLSelectElement>('#modal-recipe-id')?.value;
  const recipe_id = recipeIdRaw ? Number(recipeIdRaw) : null;
  const cook_user_id = selectedCookId(overlay);
  const repeat_weekly = state.modal?.mode === 'create'
    ? Boolean(overlay.querySelector<HTMLInputElement>('#modal-repeat-weekly')?.checked)
    : false;
  const scope = overlay.querySelector<HTMLSelectElement>('#modal-edit-scope')?.value || 'single';
  // Das Wiederholungs-Ende zählt nur, solange die Serie im Spiel ist: beim
  // Anlegen mit gesetztem Schalter, beim Bearbeiten im Serien-Umfang. Sonst
  // steht im Feld zwar ein Wert, er gehört aber zu keiner der beiden Absichten.
  const seriesScoped   = state.modal?.mode === 'create' ? repeat_weekly : scope === 'series';
  const repeatUntilEl  = overlay.querySelector<HTMLInputElement>('#modal-repeat-until');
  const repeatUntilRaw = seriesScoped ? (repeatUntilEl?.value ?? '') : '';
  // Leeres Feld heißt „ohne Ende" und geht als leerer String raus: der Server
  // unterscheidet das ausdrücklich vom fehlenden Feld (Ende bleibt unverändert).
  const repeat_until = repeatUntilRaw ? parseDateInput(repeatUntilRaw) : '';

  const reminderForm = readMealReminderForm(overlay);

  // Alle Feldfehler auf einmal, Fokus aufs erste im Bild (Critique R19):
  // der Titel steht oben, wurde aber zuletzt geprueft.
  const dateValid = Boolean(date) && isDateInputValid(dateRaw);
  const untilInvalid = Boolean(repeatUntilRaw) && (!repeat_until || !isDateInputValid(repeatUntilRaw));
  const editedMeal = state.modal?.mode === 'edit' ? state.modal.meal : null;
  const storedTime = storedMealTime(overlay, editedMeal);
  const { invalid: timeInvalid, ...time } = readMealTime(overlay, storedTime, meal_type);
  if (reportFieldErrors([
    !title && [overlay.querySelector('#modal-title'), t('common.nameRequired')],
    !dateValid && [overlay.querySelector('#modal-date'), t('calendar.invalidDate')],
    untilInvalid && [repeatUntilEl, t('calendar.invalidDate')],
    timeInvalid && [timeInvalid.field, timeInvalid.message],
    (dateValid && !untilInvalid && repeat_until && repeat_until < date && [repeatUntilEl, t('meals.recurrenceUntilBeforeStart')]) as NonNullable<Parameters<typeof reportFieldErrors>[0]>[number],
    reminderForm.dateInvalid && [reminderForm.dateEl, t('calendar.invalidDate')],
    reminderForm.timeInvalid && [reminderForm.timeEl, t('calendar.invalidDate')],
  ])) return;

  const ingredients = collectModalIngredients(overlay);

  saveBtn.disabled    = true;
  saveBtn.textContent = '…';
  // Nur diesen Dialog schliessen, nicht einen, der waehrend der Anfrage
  // aufgegangen ist (#1997).
  const dialog = captureModalContext();

  try {
    const { mode, meal } = state.modal!;
    // The meal is saved by then, so a reminder that fails only says so: a dialog
    // left open would add the new ingredients a second time on the next save.
    let reminderError: unknown = null;
    const writeReminder = (id: number, movedDays = 0) => saveMealReminder(id, reminderForm, movedDays)
      .catch((err) => { reminderError = err; return false; });

    if (mode === 'create') {
      const res = await api.post('/meals', { date, meal_type, title, notes, recipe_url, recipe_id, cook_user_id, ...time, ingredients, repeat_weekly, repeat_until });
      res.data.has_reminder = await writeReminder(res.data.id);
      state.meals.push(res.data);
    } else {
      if (scope === 'series') {
        // Ganze Serie: Template + alle Instanzen inkl. Zutaten serverseitig aktualisieren.
        //
        // DER KOCH GEHT NUR MIT, WENN IHN JEMAND IN DIESEM DIALOG GEWAEHLT HAT
        // (#1679, `cookTouched` - siehe wireCookPicker()). Der Server schreibt
        // einen mitgeschickten Koch auf die Vorlage und auf JEDE Mahlzeit der
        // Serie; ein fehlendes Feld laesst alle, wie sie sind.
        const seriesBody: Record<string, unknown> = { meal_type, title, notes, recipe_url, recipe_id, ingredients, repeat_until };
        if (state.modal!.cookTouched) seriesBody.cook_user_id = cook_user_id;
        // Like the cook: only a time changed in this dialog reaches the series (#2676).
        for (const key of ['start_time', 'duration_minutes'] as const) {
          if (time[key] !== storedTime[key]) seriesBody[key] = time[key];
        }
        await api.put(`/meals/${meal.id}?scope=series`, seriesBody);
      } else {
        // Nur diese Instanz
        await api.put(`/meals/${meal.id}`, { date, meal_type, title, notes, recipe_url, recipe_id, cook_user_id, ...time });

        // Zutaten synchronisieren
        const existingIds = new Set((meal.ingredients ?? []).map((i) => i.id));
        const keptIds     = new Set(
          ingredients.filter((i) => i.id).map((i) => parseInt(i.id!, 10))
        );

        for (const id of existingIds) {
          if (!keptIds.has(id!)) await api.delete(`/meals/ingredients/${id}`);
        }
        for (const ing of ingredients) {
          if (!ing.id) await api.post(`/meals/${meal.id}/ingredients`, { name: ing.name, quantity: ing.quantity, category: ing.category });
        }
      }

      // Per-instance reminder stays attached to `meal.id` even when editing the series (#1702).
      const movedDays = scope === 'series' ? 0 : Math.round((Date.parse(date) - Date.parse(meal.date)) / 86400000);
      await writeReminder(meal.id, movedDays);

      // Aktualisierte Woche laden
      await reloadAfterSave(() => loadWeek(state.currentWeek!));
    }

    closeModal({ force: true, context: dialog });
    mealsHooks.renderWeekGrid!();
    // Das Ergebnis, nicht der Dialogtitel: „Mahlzeit hinzufügen" als
    // Erfolgsmeldung liest sich wie eine Aufforderung (R16).
    if (reminderError) showToast(errorSentence(reminderError), 'danger');
    else showToast(mode === 'create' ? t('meals.mealSaved') : t('meals.mealUpdated'), 'success');
  } catch (err) {
    // Der Satz der App, nie der Text des Servers (#1909): ein inzwischen
    // geloeschtes Rezept nennt der Server `meals_selected_recipe_not_found`.
    showToast(errorSentence(err), 'danger');
    saveBtn.disabled    = false;
    saveBtn.textContent = state.modal?.mode === 'edit' ? t('common.save') : t('common.add');
  }
}

export function collectModalIngredients(overlay: HTMLElement) {
  const ingredients: { name: string; quantity: string | null; category: string; id: string | null }[] = [];
  overlay.querySelectorAll<HTMLElement>('.ingredient-row').forEach((row) => {
    const name = row.querySelector<HTMLInputElement>('.ingredient-row__name')!.value.trim();
    const qty = row.querySelector<HTMLInputElement>('.ingredient-row__qty')!.value.trim() || null;
    const category = row.querySelector<HTMLSelectElement>('.ingredient-row__cat')?.value || DEFAULT_CATEGORY_NAME;
    if (name) ingredients.push({ name, quantity: qty, category, id: row.dataset.ingId || null });
  });
  return ingredients;
}
