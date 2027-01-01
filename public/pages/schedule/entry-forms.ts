// The two entry forms that stay dialogs: a further shift (new and edit) and a custom field.
import type { CustomField, UiEvent } from './types.ts';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { showToast } from '/utils/toast-show.ts';
import { todayKey, addLocalDays } from '/shared/date.ts';
import { openModal, closeModal, captureModalContext, dialogInitialFocus } from '/components/modal/index.ts';
import { reportFieldError, reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { reminderOffsetOptions } from '/utils/schedule-reminder-offset.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { formData, formField, renderSchedulePage, requestReload, scheduleErrorMessage, selectedOwner, state, submitOnce, typeOptions, userName, userOptions } from './shared.ts';
import { dayRowFieldsHtml } from './rotation.ts';

/* VON UND BIS EINES ZEITRAUMS (#1777).
 *
 * Zwei Dialoge fragen einen Zeitraum ab: die neue Zusatzschicht (range_from /
 * range_to) und das Bearbeiten einer zusammengefassten Reihe (from / to). In
 * keinem folgte "Bis", wenn "Von"
 * daran vorbeizog: Von 08.10., Bis blieb 07.10., der Server sagte 400 und der
 * Toast zeigte seinen englischen Satz.
 *
 * Zwei Haelften, beide noetig: (1) "Bis" zieht mit, sobald "Von" es ueberholt -
 * das ist der haeufige Weg, und er hinterlaesst einen Einzeltag, den Normalfall
 * dieser Dialoge. (2) Wer "Bis" danach selbst vor "Von" setzt, bekommt die
 * Absage AM FELD, bevor etwas gesendet wird. Datumsschluessel (YYYY-MM-DD)
 * vergleichen sich als Text richtig. */
const RANGE_FIELD_PAIRS = [['range_from', 'range_to'], ['from', 'to']];

function rangeFields(form: HTMLFormElement) {
  for (const [fromName, toName] of RANGE_FIELD_PAIRS) {
    const from = form?.querySelector<HTMLInputElement>('[name="' + fromName + '"]');
    const to = form?.querySelector<HTMLInputElement>('[name="' + toName + '"]');
    if (from && to) return { from, to, fromName, toName };
  }
  return null;
}

const rangeReversed = (from: string, to: string) => Boolean(from && to && from > to);

/**
 * "Bis" folgt "Von". Der Datepicker meldet `change` an sich selbst.
 *
 * DIE MELDUNG AN "BIS" GEHT MIT. reportFieldError() raeumt sie erst ab, wenn
 * "Bis" SELBST `input` oder `change` meldet. Wer den verkehrten Zeitraum
 * ueber "Von" richtigstellt, fasst "Bis" nie an, und der Setter `to.value =`
 * meldet nichts: Meldung und `aria-invalid="true"` blieben auf einem
 * gueltigen Feld stehen. Deshalb meldet "Bis" hier `change`, sobald sich sein
 * Wert durch das Mitziehen geaendert hat oder seine Meldung nicht mehr stimmt -
 * dasselbe Ereignis, das der Datepicker nach einer Eingabe schickt.
 */
export function wireRangeFollow(form: HTMLFormElement) {
  const fields = rangeFields(form);
  if (!fields) return;
  fields.from.addEventListener('change', () => {
    const followed = rangeReversed(fields.from.value, fields.to.value);
    if (followed) fields.to.value = fields.from.value;
    const staleError = fields.to.getAttribute?.('aria-invalid') === 'true';
    if (followed || staleError) fields.to.dispatchEvent?.(new Event('change', { bubbles: true }));
  });
}

/**
 * Die Pruefung des Dialogs vor dem Senden: true, wenn der Zeitraum verkehrt
 * herum steht - dann traegt "Bis" die Meldung und nichts geht raus. Gelesen
 * wird, was das Formular SENDEN wuerde (`data`): im Modus "Muster" ist das
 * Feldpaar `disabled` und fehlt dort.
 */
export function reportReversedRange(form: HTMLFormElement, data: Record<string, any>) {
  const fields = rangeFields(form);
  if (!fields || !rangeReversed(data?.[fields.fromName], data?.[fields.toName])) return false;
  reportFieldError(fields.to, t('schedule.rangeOrderError'));
  return true;
}

// Ein eigener Vorlauf je Extra, unabhaengig vom haushaltweiten Feld unten -
// eine Bereitschaft will vielleicht einen laengeren Vorlauf als die eigene
// regulaere Schicht (server/services/schedule-reminders.js#syncExtraRemindersForUser).
// Gleiches Umschalter-plus-Auswahl-Muster wie der eigene Vorlauf im Modulblatt
// (settings/pages/personal-schedule.ts),
// damit sich beide Stellen gleich bedienen, auch wenn diese hier in einem
// Formular statt einer Karte lebt.
export function reminderOffsetField(selectedMinutes: number | null | undefined) {
  const active = selectedMinutes != null;
  return formSwitchRowHtml({ label: t('schedule.extraReminderOffset'), checked: active, attrs: { name: 'reminder_enabled' } })
    + '<select class="form-input" name="reminder_offset_minutes" aria-label="' + esc(t('schedule.extraReminderOffset')) + '"' + (active ? '' : ' disabled') + '>' + reminderOffsetOptions(selectedMinutes) + '</select>';
}

// Die Modale der Zusatzschicht haengen am document.body, ausserhalb von `root` -
// der Klick-/Change-Delegierte in renderShell() erreicht sie nicht, deshalb
// hier eigens verdrahtet. Ein Feld-Unterblock direkt nach dem Schichttyp-Feld,
// neu gebaut bei jedem Wechsel - dieselbe dayRowFieldsHtml(), die auch der
// Rotations-Editor benutzt.
function wireOccurrenceFieldReactivity(scope: ParentNode | null) {
  scope?.querySelectorAll<HTMLInputElement>('[name="shift_type_id"]').forEach((select) => {
    select.addEventListener('change', () => {
      const container = select.closest<HTMLElement>('fieldset') ?? select.closest<HTMLElement>('form');
      const existing = container?.querySelector<HTMLElement>('[data-day-row-fields]');
      const html = dayRowFieldsHtml(Number(select.value) || null);
      if (existing) {
        existing.insertAdjacentHTML('afterend', html);
        existing.remove();
      } else if (html) select.closest<HTMLElement>('.form-field')?.insertAdjacentHTML('afterend', html);
      window.lucide?.createIcons({ el: container });
    });
  });
}

/**
 * Additiv zu Muster/Override, deshalb ein eigenes, kleines Formular. Eine
 * Gruppe statt einer einzelnen Zeile: eine einzelne Zusatzschicht ist eine
 * Gruppe der Groesse 1 (from === to). Extras haben aber
 * kein ON CONFLICT wie Overrides: das Speichern legt fuer den neuen Zeitraum
 * zuerst frische Zeilen an und loescht die alten IDs erst danach - schlaegt
 * das Anlegen fehl, bleiben hoechstens Duplikate statt eines Datenverlusts.
 */
export function openExtraGroupEditModal(group: any, { onClose }: { onClose?: () => void } = {}) {
  const content = '<form id="schedule-create-form" novalidate class="form-stack schedule-modal-form" data-form="extra-edit-range">'
    + '<input type="hidden" name="ids" value="' + esc(group.ids.join(',')) + '">'
    + '<input type="hidden" name="user_id" value="' + esc(String(group.user_id)) + '">'
    // Own times of the shifts (leaving early): they stay as long as the shift type does.
    + (group.start_time ? '<input type="hidden" name="own_times" value="' + esc(`${group.shift_type_id} ${group.start_time} ${group.end_time}`) + '">' : '')
    // Values of fields taken off the shift type: the new rows take them over while the type stays.
    + (group.detached_field_values ? '<input type="hidden" name="detached" value="' + esc(JSON.stringify([group.shift_type_id, group.detached_field_values])) + '">' : '')
    + formField(t('schedule.owner'), '<input class="form-input" readonly value="' + esc(userName(group.user_id)) + '">')
    + formField(t('schedule.rangeFrom'), '<yuvomi-datepicker required name="from" type="date" label="' + esc(t('schedule.rangeFrom')) + '" value="' + esc(group.from) + '"></yuvomi-datepicker>')
    + formField(t('schedule.rangeTo'), '<yuvomi-datepicker required name="to" type="date" label="' + esc(t('schedule.rangeTo')) + '" value="' + esc(group.to) + '"></yuvomi-datepicker>')
    + formField(t('schedule.shiftType'), '<select class="form-input" required name="shift_type_id">' + typeOptions(group.shift_type_id, false) + '</select>')
    + dayRowFieldsHtml(group.shift_type_id, group.field_values)
    + formField(t('schedule.note'), '<input class="form-input" name="note" maxlength="5000" value="' + esc(group.note ?? '') + '">')
    + reminderOffsetField(group.reminder_offset_minutes)
    + '<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">' + esc(t('common.cancel')) + '</button><button type="submit" class="btn btn--primary">' + esc(t('schedule.save')) + '</button></div></form>';
  openModal({
    title: t('schedule.editExtraShift'),
    size: 'md',
    content,
    onClose,
    onSave: (modal) => {
      const form = modal.querySelector('#schedule-create-form');
      wireReminder(form);
      wireOccurrenceFieldReactivity(form);
      wireRangeFollow(form);
      form?.addEventListener('submit', saveCreatedSchedule);
    },
  });
}

// `[data-field-value]`-Eingaben tragen bewusst kein `name` - ihr Schluessel
// ist die Feld-Id, nicht ein fester Formularname, deshalb liest sie die
// native FormData() nicht mit. Auf den uebergebenen Bereich begrenzt statt
// das ganze Formular zu durchsuchen: das gemeinsame Anlege-Formular haelt
// bis zu zwei Feld-Unterbloecke gleichzeitig im DOM (Ersetzen/Hinzufuegen je
// eigenes <fieldset>), nur einer davon aktiv - sonst laesen bereits
// getippte, aber inzwischen verlassene Werte des anderen Modus mit hinein.
function collectFieldValues(scope: ParentNode | null) {
  const values: Record<string, string> = {};
  scope?.querySelectorAll<HTMLInputElement>('[data-field-value]').forEach((input: HTMLInputElement) => {
    if (input.value.trim()) values[input.dataset.fieldValue!] = input.value.trim();
  });
  return values;
}

export function openExtraCreate({ userId = null, dateKey = null }: { userId?: number | null; dateKey?: string | null } = {}) {
  const content = '<form id="schedule-create-form" novalidate class="form-stack schedule-modal-form" data-form="extra-create">'
    + formField(t('schedule.owner'), '<select class="form-input" required name="user_id">' + userOptions(userId ?? selectedOwner()) + '</select>')
    + formField(t('schedule.rangeFrom'), '<yuvomi-datepicker name="range_from" type="date" label="' + esc(t('schedule.rangeFrom')) + '" value="' + esc(dateKey ?? todayKey()) + '"></yuvomi-datepicker>')
    + formField(t('schedule.rangeTo'), '<yuvomi-datepicker name="range_to" type="date" label="' + esc(t('schedule.rangeTo')) + '" value="' + esc(dateKey ?? todayKey()) + '"></yuvomi-datepicker>')
    // Without a single shift type there is nothing to choose: the hint stands in its place and turns into the
    // message on submit (reportMissingShiftTypes).
    + (state.types.length
      ? formField(t('schedule.shiftType'), '<select class="form-input" required name="shift_type_id">' + typeOptions(null, false) + '</select>')
      : '<p class="form-hint schedule-no-types-hint">' + esc(t('schedule.noShiftTypesHint')) + '</p>')
    + reminderOffsetField(null) + dayRowFieldsHtml(state.types[0]?.id ?? null)
    + formField(t('schedule.note'), '<input class="form-input" name="note" maxlength="5000">')
    + '<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">' + esc(t('common.cancel')) + '</button><button type="submit" class="btn btn--primary" data-role="save-entry">' + esc(t('common.add')) + '</button></div></form>';
  openModal({
    staged: true,
    title: t('schedule.day.extraShift'),
    size: 'md',
    content,
    onSave: (modal) => {
      const form = modal.querySelector('#schedule-create-form');
      wireReminder(form);
      wireOccurrenceFieldReactivity(form);
      wireRangeFollow(form);
      form?.addEventListener('submit', saveCreatedSchedule);
    },
  });
}

function wireReminder(form: HTMLFormElement | null) {
  form?.querySelector('[name="reminder_enabled"]')?.addEventListener('change', (event: UiEvent) => {
    form.querySelector<HTMLSelectElement>('[name="reminder_offset_minutes"]')!.disabled = !event.currentTarget.checked;
  });
}

/**
 * A further shift without a single shift type: the primary button stays usable, and submitting says so where the
 * type choice would stand.
 * @returns true when nothing may be sent
 */
export function reportMissingShiftTypes(form: HTMLFormElement) {
  if (form?.dataset.form !== 'extra-create' || state.types.length) return false;
  const hint = form.querySelector<HTMLElement>('.schedule-no-types-hint');
  if (!hint) return false;
  hint.classList.add('form-hint--danger');
  hint.setAttribute('role', 'alert');
  hint.tabIndex = -1;
  hint.focus({ preventScroll: false });
  return true;
}

export const saveCreatedSchedule = (event: UiEvent) => submitOnce(event, saveCreatedScheduleNow);

async function saveCreatedScheduleNow(event: UiEvent) {
  event.preventDefault();
  const form = event.currentTarget;
  // No browser bubbles: the form carries `novalidate`, the rules of the markup speak at the field.
  if (reportFieldErrors(constraintErrors(form))) return;
  if (reportMissingShiftTypes(form)) return;
  const data = formData(form);
  if (reportReversedRange(form, data)) return;
  // The dialog that was sent from: only it closes at the end (#1997).
  const modalContext = captureModalContext();
  const [detachedType, detached] = data.detached ? JSON.parse(data.detached) : [];
  const payload = () => ({
    user_id: Number(data.user_id),
    shift_type_id: Number(data.shift_type_id),
    note: data.note,
    reminder_offset_minutes: form.elements.reminder_enabled.checked ? Number(data.reminder_offset_minutes) : null,
    field_values: collectFieldValues(form),
    ...(detachedType === Number(data.shift_type_id) ? { detached_field_values: detached } : {}),
  });
  try {
    if (form.dataset.form === 'extra-create') {
      if (data.range_from === data.range_to) await api.post('/schedule/extras', { ...payload(), date_key: data.range_from });
      else await api.post('/schedule/extras/fill', { ...payload(), from: data.range_from, to: data.range_to });
    }
    if (form.dataset.form === 'extra-edit-range') {
      // Extras have no ON CONFLICT: first the new rows for the (moved) range, then the old ids. A failed second
      // step costs a duplicate at worst, never data.
      const [ownType, start_time, end_time] = (data.own_times ?? '').split(' ');
      // The range route takes no own times: such shifts are written day by day.
      if (ownType === data.shift_type_id) {
        for (let day = data.from; day <= data.to; day = addLocalDays(day, 1)) await api.post('/schedule/extras', { ...payload(), date_key: day, start_time, end_time });
      } else if (data.from === data.to) await api.post('/schedule/extras', { ...payload(), date_key: data.from });
      else await api.post('/schedule/extras/fill', { ...payload(), from: data.from, to: data.to });
      for (const id of data.ids.split(',')) await api.delete(`/schedule/extras/${id}`);
    }
    await reloadAfterSave(() => requestReload());
    renderSchedulePage();
    await closeModal({ force: true, context: modalContext });
    showToast(t('schedule.saved'), 'success');
  } catch (error) {
    // The dialog stays open with the input; only the sentence.
    showToast(scheduleErrorMessage(error), 'danger');
  }
}

// Eigenes, kleines Modal statt eines vierten Zweigs in saveCreatedSchedule():
// die Registrierung eines Feldes ist ein Ein-Feld-Formular ohne Beruehrung mit
// Mustern/Ausnahmen/Extras, ein weiterer Zweig dort haette nur die ohnehin
// schon grosse Funktion weiter aufgeblaeht.
export function openCustomFieldModal(field: CustomField | null = null) {
  const isEdit = Boolean(field);
  openModal({
    title: isEdit ? t('schedule.editCustomField') : t('schedule.createCustomField'),
    size: 'sm',
    initialFocus: dialogInitialFocus(isEdit),
    content: '<form id="schedule-custom-field-form" novalidate class="form-stack schedule-modal-form">'
      + formField(t('schedule.fieldName'), '<input class="form-input" required name="name" maxlength="100" value="' + esc(field?.name ?? '') + '">')
      + '<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">' + esc(t('common.cancel')) + '</button><button type="submit" class="btn btn--primary">' + esc(t(isEdit ? 'schedule.save' : 'common.add')) + '</button></div></form>',
    onSave: (modal) => {
      modal.querySelector('#schedule-custom-field-form')?.addEventListener('submit', (event: UiEvent) => saveCustomField(event, field?.id ?? null));
    },
  });
}

export const saveCustomField = (event: UiEvent, fieldId: number | null) => submitOnce(event, (inner: UiEvent) => saveCustomFieldNow(inner, fieldId));

async function saveCustomFieldNow(event: UiEvent, fieldId: number | null) {
  event.preventDefault();
  const form = event.currentTarget;
  // KEINE BROWSER-BLASEN (Critique R21, Muster der Gesundheit): das Formular
  // traegt `novalidate`, die Regeln des Markups melden sich am Feld.
  if (reportFieldErrors(constraintErrors(form))) return;
  const data = formData(form);
  const modalContext = captureModalContext();
  try {
    if (fieldId) await api.put(`/schedule/custom-fields/${fieldId}`, data);
    else await api.post('/schedule/custom-fields', data);
    await reloadAfterSave(() => requestReload());
    renderSchedulePage();
    await closeModal({ force: true, context: modalContext });
    showToast(t('schedule.saved'), 'success');
  } catch (error) {
    // Der Dialog bleibt offen mit der Eingabe; nur der Satz.
    showToast(scheduleErrorMessage(error), 'danger');
  }
}

