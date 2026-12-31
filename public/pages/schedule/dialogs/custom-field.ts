/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { html } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw, fieldDefault } from '/utils/lit-draw.ts';
import { openModal, closeModal, captureModalContext, dialogInitialFocus } from '/components/modal/index.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { scheduleHooks } from '../state.ts';
import { scheduleErrorMessage } from '../errors.ts';
import { formData } from '../form-values.ts';
import { formField } from '../form-fields.ts';
import type { CustomField } from '../types.ts';
import { showToast } from '/utils/toast-show.ts';

// Eigenes, kleines Modal statt eines vierten Zweigs in saveCreatedSchedule():
// die Registrierung eines Feldes ist ein Ein-Feld-Formular ohne Beruehrung mit
// Mustern/Ausnahmen/Extras, ein weiterer Zweig dort haette nur die ohnehin
// schon grosse Funktion weiter aufgeblaeht.
export function openCustomFieldModal(field: CustomField | null = null) {
  const isEdit = Boolean(field);
  const view = html`<form id="schedule-custom-field-form" novalidate class="form-stack schedule-modal-form">${formField(t('schedule.fieldName'), (id) => html`<input id="${id}" class="form-input" required name="name" maxlength="100" ${fieldDefault(field?.name ?? '')}>`, '', { required: true })}<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button><button type="submit" class="btn btn--primary">${t(isEdit ? 'schedule.save' : 'common.add')}</button></div></form>`;
  openModal({
    title: isEdit ? t('schedule.editCustomField') : t('schedule.createCustomField'),
    size: 'sm',
    initialFocus: dialogInitialFocus(isEdit),
    mount: (body: HTMLElement) => draw(body, view),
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
