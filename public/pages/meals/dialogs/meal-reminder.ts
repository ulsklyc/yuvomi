/**
 * The per-user reminder section of the meal dialog (#1702).
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { swapFieldsKeepingDirtyBase } from '/components/modal/index.ts';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { t, formatDateInput, formatTimeInput, parseDateInput, parseTimeInput, isDateInputValid, formatTime, timeSuffix } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { draw, fieldDefault, foreign, type Markup } from '/utils/lit-draw.ts';
import { parseRemindAtAsUtc } from '/utils/reminder-offset.ts';
import { wallTimeToInstantMs, zonedFields } from '/shared/timezone.ts';
import { addLocalDays } from '/shared/date.ts';
import { refresh as refreshReminders } from '/reminders.ts';
import { state } from '../state.ts';
import { reminderAccess } from '../access.ts';
import { readMealTime, storedMealTime } from './meal-time.ts';
import type { Meal, MealReminder } from '../types.ts';

/** The reminder time of a meal without a start time of its own (matches server REMINDER_TIME). */
const DEFAULT_MEAL_REMINDER_TIME = '09:00';

const QUARTER_HOUR_MS = 15 * 60 * 1000;

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Convert a stored naive-UTC remind_at string into household wall-clock date + time strings. */
function mealReminderWallParts(remindAt: string | null | undefined): { date: string; time: string } | null {
  if (!remindAt) return null;
  const at = parseRemindAtAsUtc(remindAt);
  if (Number.isNaN(at.getTime())) return null;
  const f = zonedFields(at);
  if (!f) return null;
  return {
    date: `${String(f.year).padStart(4, '0')}-${pad2(f.month)}-${pad2(f.day)}`,
    time: `${pad2(f.hour)}:${pad2(f.minute)}`,
  };
}

/** Convert household wall-clock date (YYYY-MM-DD) + time (HH:MM) into naive-UTC YYYY-MM-DDTHH:MM:SS. */
function mealReminderToUtc(date: string, time: string): string | null {
  if (!date || !time) return null;
  const ms = wallTimeToInstantMs(`${date}T${time}:00`);
  if (ms === null || Number.isNaN(ms)) return null;
  return new Date(ms).toISOString().slice(0, 19);
}

/**
 * The day and time a new reminder starts with, in household wall-clock time: the
 * start of the meal, 09:00 without one, and never a moment already gone (the next
 * quarter hour then). THE one place for this rule: a start time from anywhere
 * else, such as household meal times, comes in as `startTime`.
 */
function defaultReminderParts(mealDate: string, startTime: string | null | undefined, nowMs = Date.now()): { date: string; time: string } {
  const planned = { date: mealDate, time: startTime || DEFAULT_MEAL_REMINDER_TIME };
  const at = mealDate ? wallTimeToInstantMs(`${planned.date}T${planned.time}:00`) : null;
  if (at === null || at > nowMs) return planned;
  const next = (Math.floor(nowMs / QUARTER_HOUR_MS) + 1) * QUARTER_HOUR_MS;
  return mealReminderWallParts(new Date(next).toISOString().slice(0, 19)) ?? planned;
}

/**
 * What the fields show for a stored reminder whose meal moved by `days`. The
 * server may store another moment: without a household zone it counts in its own.
 */
function movedRemindAt(remindAt: string, days: number): string | null {
  const wall = days ? mealReminderWallParts(remindAt) : null;
  return wall ? mealReminderToUtc(addLocalDays(wall.date, days), wall.time) : remindAt;
}

/** Format a stored meal reminder for display in the read view. */
export function formatMealReminderText(reminder: MealReminder | null | undefined): string {
  if (!reminder?.remind_at) return '';
  const at = parseRemindAtAsUtc(reminder.remind_at);
  if (Number.isNaN(at.getTime())) return '';
  const when = `${dateText(at)} ${formatTime(at)} ${timeSuffix()}`.trimEnd();
  return reminder.note ? `${when} · ${reminder.note}` : when;
}

export function mealReminderSection({
  defaultDate,
  meal = null,
  reminder = null,
}: {
  defaultDate?: string;
  meal?: Meal | null;
  reminder?: MealReminder | null;
}): Markup {
  const access = reminderAccess();
  if (access === 'none' || (access === 'read' && !reminder)) {
    return html`<div class="meal-reminder-slot" id="meal-reminder-slot" hidden></div>`;
  }

  const locked = access === 'read';
  const hasReminder = Boolean(reminder);
  const { date: dateVal, time: timeVal } = mealReminderWallParts(reminder?.remind_at)
    ?? defaultReminderParts(defaultDate ?? '', meal?.start_time);
  const isRecurring = Boolean(meal?.recurrence_template_id);

  return html`
    <div class="meal-reminder-slot" id="meal-reminder-slot">
      <div class="reminder-section meal-reminder">
        <div class="reminder-section__header">
          ${foreign(formSwitchRowHtml({
            label: t('reminders.enableLabel'),
            checked: hasReminder,
            disabled: locked,
            attrs: { id: 'meal-reminder-toggle' },
          }))}
        </div>
        ${locked ? html`<p class="form-hint">${t('reminders.readOnlyNotice')}</p>` : nothing}
        <div class="meal-reminder__fields" id="meal-reminder-fields" ?hidden=${!hasReminder}>
          <p class="form-hint" id="meal-reminder-series-hint" ?hidden=${!isRecurring}>${t('meals.reminderSingleInstanceHint')}</p>
          <div class="modal-grid modal-grid--2">
            <div class="form-group">
              <label class="form-label" for="meal-reminder-date">${t('reminders.dateLabel')}</label>
              <yuvomi-datepicker type="date" id="meal-reminder-date"
                                 value="${dateVal ? formatDateInput(dateVal) : ''}" ?disabled=${locked}></yuvomi-datepicker>
            </div>
            <div class="form-group">
              <label class="form-label" for="meal-reminder-time">${t('reminders.timeLabel')}</label>
              <yuvomi-datepicker type="time" id="meal-reminder-time"
                                 value="${formatTimeInput(timeVal)}" ?disabled=${locked}></yuvomi-datepicker>
            </div>
          </div>
          <div class="form-group">
            <label class="form-label" for="meal-reminder-note">${t('meals.reminderNoteLabel')}</label>
            <input type="text" class="form-input" id="meal-reminder-note" maxlength="200"
                   placeholder="${t('meals.reminderNotePlaceholder')}"
                   ${fieldDefault(reminder?.note ?? '')} ?disabled=${locked}>
          </div>
        </div>
      </div>
    </div>`;
}

/** What the dialog keeps about the reminder fields while it is open. */
interface ReminderFields {
  meal: Meal | null | undefined;
  startDate: string | undefined;
  /** Day or time was picked by hand: the default no longer touches them. */
  chosen: boolean;
}

/** The day the meal has once this dialog is saved: a series save leaves it. */
function mealDateInForm(panel: HTMLElement, startDate: string | undefined): string {
  const series = panel.querySelector<HTMLSelectElement>('#modal-edit-scope')?.value === 'series';
  return series ? (startDate ?? '') : parseDateInput(panel.querySelector<HTMLInputElement>('#modal-date')?.value ?? '');
}

/** Puts the default for the meal as the form has it now into untouched fields; `false`: not ours to set. */
function applyDefault(panel: HTMLElement, fields: ReminderFields): boolean {
  if (fields.chosen || state.modal?.initialReminder) return false;
  const mealDate = mealDateInForm(panel, fields.startDate);
  const dateEl = panel.querySelector<HTMLInputElement>('#meal-reminder-date');
  const timeEl = panel.querySelector<HTMLInputElement>('#meal-reminder-time');
  if (!mealDate || !dateEl || !timeEl) return true;
  const mealType = panel.querySelector<HTMLInputElement>('#modal-type')?.value ?? '';
  const time = readMealTime(panel, storedMealTime(panel, fields.meal), mealType);
  const next = defaultReminderParts(mealDate, time.invalid ? null : time.start_time);
  dateEl.value = formatDateInput(next.date);
  timeEl.value = formatTimeInput(next.time);
  return true;
}

function attachReminderListeners(panel: HTMLElement, reminderFields: ReminderFields) {
  const toggle = panel.querySelector<HTMLInputElement>('#meal-reminder-toggle');
  const fields = panel.querySelector<HTMLElement>('#meal-reminder-fields');
  const dateEl = panel.querySelector<HTMLInputElement>('#meal-reminder-date');
  const timeEl = panel.querySelector<HTMLInputElement>('#meal-reminder-time');
  if (!toggle || !fields) return;

  toggle.addEventListener('change', () => {
    fields.hidden = !toggle.checked;
    if (toggle.checked) applyDefault(panel, reminderFields);
  });

  const markChosen = () => { reminderFields.chosen = true; };
  for (const el of [dateEl, timeEl]) {
    el?.addEventListener('change', markChosen);
    el?.addEventListener('input', markChosen);
  }
}

/**
 * The reminder date moves with the meal date, by the same number of days, as the
 * server does for a meal that is moved (services/meal-reminders.js). With the
 * series scope the date field is not saved, so the reminder stays put. A new
 * reminder nobody gave a day or time follows the meal's start as well.
 */
function followMealDate(panel: HTMLElement, fields: ReminderFields) {
  const { startDate } = fields;
  let applied = startDate ?? '';
  const follow = () => {
    const next = mealDateInForm(panel, startDate);
    if (applyDefault(panel, fields)) {
      applied = next || applied;
      return;
    }
    const dateEl = panel.querySelector<HTMLInputElement>('#meal-reminder-date');
    if (!applied || !next || next === applied) return;
    const days = Math.round((Date.parse(next) - Date.parse(applied)) / 86400000);
    const current = parseDateInput(dateEl?.value ?? '');
    if (dateEl && current) dateEl.value = formatDateInput(addLocalDays(current, days));
    applied = next;
  };
  // Delegated: the scope select keeps its one own listener (cook picker).
  panel.addEventListener?.('change', (event) => {
    if ((event.target as Element).closest?.('#modal-date, #modal-edit-scope, #modal-start-time, #modal-type')) follow();
  });
  // After the stored reminder was drawn: it belongs to the stored day again.
  return () => {
    applied = startDate ?? '';
    follow();
  };
}

export function wireMealReminder(panel: HTMLElement, meal: Meal | null | undefined, defaultDate?: string) {
  const startDate = meal?.date ?? defaultDate;
  const fields: ReminderFields = { meal, startDate, chosen: false };
  attachReminderListeners(panel, fields);
  const repeat = panel.querySelector<HTMLInputElement>('#modal-repeat-weekly');
  repeat?.addEventListener('change', () => {
    const hint = panel.querySelector<HTMLElement>('#meal-reminder-series-hint');
    if (hint) hint.hidden = !repeat.checked;
  });
  const refollow = followMealDate(panel, fields);
  // The week answer says whether there is one to load (`has_reminder`).
  if (!meal?.has_reminder || reminderAccess() === 'none') return;

  // Until it is here nobody can change it, and a save leaves it alone.
  const opened = state.modal;
  opened!.initialReminder = undefined;
  const toggle = panel.querySelector<HTMLInputElement>('#meal-reminder-toggle');
  if (toggle) toggle.disabled = true;
  api.get(`/reminders?entity_type=meal&entity_id=${meal.id}`)
    .then((res) => {
      if (state.modal !== opened) return;
      const reminder: MealReminder | null = res?.data ?? null;
      state.modal!.initialReminder = reminder;
      const slot = panel.querySelector<HTMLElement>('#meal-reminder-slot');
      if (!slot) return;
      if (!reminder && reminderAccess() === 'read') return;
      swapFieldsKeepingDirtyBase(panel, () => {
        draw(slot, mealReminderSection({ defaultDate: startDate, meal, reminder }), 'afterend');
        slot.remove();
      });
      attachReminderListeners(panel, fields);
      refollow();
    })
    .catch((err) => {
      console.error('[Meals] loadMealReminder error:', err);
    });
}

interface MealReminderFormValue {
  enabled: boolean;
  dateRaw: string;
  timeRaw: string;
  dateEl: HTMLInputElement | null;
  timeEl: HTMLInputElement | null;
  date: string;
  time: string;
  note: string | null;
  remindAt: string | null;
  dateInvalid: boolean;
  timeInvalid: boolean;
  /** The stored reminder these fields were read against; `undefined`: not loaded (yet). */
  stored: MealReminder | null | undefined;
}

export function readMealReminderForm(panel: HTMLElement): MealReminderFormValue {
  const toggle = panel.querySelector<HTMLInputElement>('#meal-reminder-toggle');
  const enabled = Boolean(toggle?.checked);
  const dateEl = panel.querySelector<HTMLInputElement>('#meal-reminder-date');
  const timeEl = panel.querySelector<HTMLInputElement>('#meal-reminder-time');
  const noteEl = panel.querySelector<HTMLInputElement>('#meal-reminder-note');
  const dateRaw = dateEl?.value ?? '';
  const timeRaw = timeEl?.value ?? '';
  const date = enabled ? parseDateInput(dateRaw) : '';
  const time = enabled ? parseTimeInput(timeRaw) : '';
  const note = enabled ? (noteEl?.value.trim() || null) : null;
  const dateInvalid = enabled && (!date || !isDateInputValid(dateRaw));
  const timeInvalid = enabled && !time;
  const stored = state.modal?.initialReminder;
  const converted = enabled && !dateInvalid && !timeInvalid ? mealReminderToUtc(date, time) : null;
  // The repeated hour of autumn shows the same time twice. Reading the fields
  // back always lands on the later one, so a stored reminder at the earlier one
  // would be rewritten an hour later when nobody touched the fields (#4153).
  const storedWall = mealReminderWallParts(stored?.remind_at);
  const remindAt = storedWall && storedWall.date === date && storedWall.time === time
    ? stored!.remind_at
    : converted;
  return { enabled, dateRaw, timeRaw, dateEl, timeEl, date, time, note, remindAt, dateInvalid, timeInvalid, stored };
}

/** Does the server hold what the fields say? `null`: it holds no reminder any more. */
async function reminderIsStored(mealId: number, { stored, remindAt, note }: MealReminderFormValue, movedDays: number): Promise<boolean | null> {
  const minute = (at: string | null | undefined) => at?.slice(0, 16);
  const untouched = Boolean(stored) && (stored!.note ?? null) === note
    && minute(movedRemindAt(stored!.remind_at, movedDays)) === minute(remindAt);
  if (!untouched) return false;
  if (!movedDays) return true;
  // Compare with what the server made of the move, never with a forecast of it.
  const now: MealReminder | null = (await api.get(`/reminders?entity_type=meal&entity_id=${mealId}`))?.data ?? null;
  // Dismissed or removed elsewhere meanwhile: it stays that way.
  if (!now) return null;
  if (minute(now.remind_at) === minute(remindAt)) return true;
  // Both past: it may have gone out already, and a new row would send it again.
  const past = (at: string) => parseRemindAtAsUtc(at).getTime() <= Date.now();
  return past(now.remind_at) && past(remindAt!);
}

/**
 * Writes only what differs from the stored reminder: a POST replaces the row, so
 * saving an unchanged one would send a delivered reminder a second time.
 * It compares with what was stored when the form was read: the dialog may close,
 * or the stored one arrive, while the meal is being saved.
 * `movedDays`: how far this save moved the meal; the server moved the reminder.
 */
export async function saveMealReminder(mealId: number, value: MealReminderFormValue, movedDays = 0): Promise<boolean> {
  if (reminderAccess() !== 'write') return false;
  const { stored } = value;

  if (value.enabled && value.remindAt) {
    const isStored = await reminderIsStored(mealId, value, movedDays);
    if (isStored !== false) return isStored === true;
    await api.post('/reminders', {
      entity_type: 'meal',
      entity_id: Number(mealId),
      remind_at: value.remindAt,
      note: value.note,
    });
  } else if (stored) {
    await api.delete(`/reminders?entity_type=meal&entity_id=${mealId}`);
  } else {
    return false;
  }
  refreshReminders();
  return value.enabled;
}
