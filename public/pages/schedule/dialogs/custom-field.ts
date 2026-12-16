/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { openModal, closeModal, captureModalContext, reportFieldErrors, constraintErrors, dialogInitialFocus } from '/components/modal.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';
import { scheduleHooks } from '../state.ts';
import { scheduleErrorMessage } from '../errors.ts';
import { formData } from '../form-values.ts';
import { formField } from '../form-fields.ts';
import type { CustomField } from '../types.ts';
import { showToast } from '/utils/toast-show.js';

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
      modal.querySelector('#schedule-custom-field-form')?.addEventListener('submit', (event: Event) => saveCustomField(event, field?.id ?? null));
    },
  });
}

export async function saveCustomField(event: Event, fieldId: number | null) {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  // KEINE BROWSER-BLASEN (Critique R21, Muster der Gesundheit): das Formular
  // traegt `novalidate`, die Regeln des Markups melden sich am Feld.
  if (reportFieldErrors(constraintErrors(form))) return;
  const data = formData(form);
  const modalContext = captureModalContext();
  try {
    if (fieldId) await api.put(`/schedule/custom-fields/${fieldId}`, data);
    else await api.post('/schedule/custom-fields', data);
    await reloadAfterSave(() => scheduleHooks.reloadAfterWrite!());
    scheduleHooks.renderPage!();
    await closeModal({ force: true, context: modalContext });
    showToast(t('schedule.saved'), 'success');
  } catch (error) {
    // Der Dialog bleibt offen mit der Eingabe; nur der Satz.
    showToast(scheduleErrorMessage(error), 'danger');
  }
}
