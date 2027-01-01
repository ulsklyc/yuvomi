/**
 * Start time and duration of the meal dialog (#2676).
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 *
 * Both fields show the value that applies; the plan stores only an OWN one.
 * A field is untouched while the meal had nothing stored and it still shows the
 * default: it then sends nothing, and the time follows a change of the meal type.
 */

import { html } from 'lit-html';
import { t, formatTimeInput, parseTimeInput } from '/i18n.js';
import { fieldDefault, type Markup } from '/utils/lit-draw.ts';
import { mealTime, MEAL_DEFAULT_DURATION, MEAL_MAX_DURATION } from '/shared/meal-time.ts';
import type { Meal } from '../types.ts';

type StoredTime = Pick<Meal, 'start_time' | 'duration_minutes'>;

/** What is stored in the chosen scope: the time of this meal or that of its series. */
export function storedMealTime(panel: HTMLElement, meal: Meal | null | undefined): StoredTime {
  const series = meal?.recurrence_template_id && panel.querySelector<HTMLSelectElement>('#modal-edit-scope')?.value === 'series';
  return {
    start_time: (series ? meal.recurrence_start_time : meal?.start_time) ?? null,
    duration_minutes: (series ? meal.recurrence_duration_minutes : meal?.duration_minutes) ?? null,
  };
}

const defaultStart = (mealType: string) => mealTime({ meal_type: mealType }).start;

export function mealTimeFields(meal: Meal | null | undefined, mealType: string): Markup {
  const time = mealTime({ meal_type: mealType, start_time: meal?.start_time, duration_minutes: meal?.duration_minutes });
  return html`
    <div class="form-pair">
      <div class="form-group">
        <label class="form-label" for="modal-start-time">${t('meals.startTimeLabel')}</label>
        <yuvomi-datepicker type="time" id="modal-start-time" value="${formatTimeInput(time.start)}" label="${t('meals.startTimeLabel')}"></yuvomi-datepicker>
      </div>
      <div class="form-group">
        <label class="form-label" for="modal-duration">${t('meals.durationLabel')}</label>
        <input type="number" class="form-input" id="modal-duration" inputmode="numeric" min="1" max="${MEAL_MAX_DURATION}" step="1" ${fieldDefault(String(time.duration))}>
      </div>
    </div>`;
}

/**
 * A change of the meal type moves an untouched start time to the new default, a
 * change of the scope (the returned function) shows what that scope has stored.
 * An entered value stays - tracked per field from the moment the user touches it
 * (#4064: matching it to "still shows what's stored" breaks once a coincidence
 * makes the entered value equal to the other scope's own stored value).
 */
export function wireMealTimeFields(panel: HTMLElement, meal: Meal | null | undefined): () => void {
  const typeField = panel.querySelector<HTMLInputElement>('#modal-type');
  const start = panel.querySelector<HTMLInputElement>('#modal-start-time');
  if (!typeField || !start) return () => {};
  const duration = panel.querySelector<HTMLInputElement>('#modal-duration');
  let startEdited = false;
  let durationEdited = false;
  start.addEventListener('input', () => { startEdited = true; });
  duration?.addEventListener('input', () => { durationEdited = true; });
  const refresh = () => {
    const now = mealTime({ meal_type: typeField.value, ...storedMealTime(panel, meal) });
    if (!startEdited) start.value = formatTimeInput(now.start);
    if (duration && !durationEdited) duration.value = String(now.duration);
  };
  typeField.addEventListener('change', refresh);
  return refresh;
}

/**
 * What the two fields mean: `null` for "no own value". `invalid` names the field
 * that cannot be read.
 */
export function readMealTime(panel: HTMLElement, stored: StoredTime, mealType: string) {
  const startEl = panel.querySelector<HTMLInputElement>('#modal-start-time');
  const durationEl = panel.querySelector<HTMLInputElement>('#modal-duration');
  // The datepicker reports text it cannot read as "": the typed text tells them apart.
  const startText = String(startEl?.querySelector?.<HTMLInputElement>('.ydp__input')?.value || startEl?.value || '').trim();
  const durationText = String(durationEl?.value ?? '').trim();
  const start = startText ? parseTimeInput(startText) : '';
  const duration = Number(durationText);
  // Canonical `HH:MM`, or nothing the server would take.
  const invalid = startText && !/^([01]\d|2[0-3]):[0-5]\d$/.test(start) ? { field: startEl, message: t('meals.startTimeInvalid') }
    : durationEl?.validity?.badInput || (durationText && !(Number.isInteger(duration) && duration >= 1 && duration <= MEAL_MAX_DURATION))
      ? { field: durationEl, message: t('meals.durationInvalid') }
      : null;
  return {
    invalid,
    start_time: !start || (!stored.start_time && start === defaultStart(mealType)) ? null : start,
    duration_minutes: !durationText || (!stored.duration_minutes && duration === MEAL_DEFAULT_DURATION) ? null : duration,
  };
}
