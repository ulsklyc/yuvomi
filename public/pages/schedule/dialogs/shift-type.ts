/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { openModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { scheduleMod, scheduleHooks } from '../state.ts';
import { readOnly } from '../access.ts';
import { scheduleErrorMessage } from '../errors.ts';
import { formData } from '../form-values.ts';
import { shiftFields } from '../form-fields.ts';
import { shiftTypeFieldsEditor } from '../views/shift-types.ts';
import { wireEditorActions, wireShiftTypeFieldSortables, collectShiftTypeFields } from './editor.ts';
import type { ShiftType } from '../types.ts';
import { showToast } from '/utils/toast-show.ts';

/**
 * Bearbeiten einer Schichtart: DERSELBE Dialog wie das Anlegen (Entscheidung
 * R17, E1) - dieselben Felder, derselbe Fuss "Abbrechen + Speichern". Die
 * eigenen Felder stehen als aufklappbarer Abschnitt darunter und gehen mit
 * demselben Knopf mit.
 */
export function openShiftTypeEditModal(type: ShiftType) {
  const fieldsEditor = scheduleMod.state.customFields.length ? shiftTypeFieldsEditor(type) : nothing;
  const view = html`<form id="schedule-edit-form" novalidate class="form-stack schedule-modal-form" data-form="shift-update" data-id="${type.id}">${shiftFields(type)}${fieldsEditor}<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button><button type="submit" class="btn btn--primary">${t('schedule.save')}</button></div></form>`;
  openModal({
    title: t('schedule.editShiftType'),
    size: 'md',
    mount: (body: HTMLElement) => draw(body, view),
    onSave: (modal) => {
      const form = modal.querySelector('#schedule-edit-form');
      wireEditorActions(form);
      wireShiftTypeFieldSortables(form);
      form?.addEventListener('submit', saveShiftTypeEdit);
    },
  });
}

export async function saveShiftTypeEdit(event: Event) {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  if (readOnly()) return;
  // KEINE BROWSER-BLASEN (Critique R21, Muster der Gesundheit): das Formular
  // traegt `novalidate`, die Regeln des Markups melden sich am Feld.
  if (reportFieldErrors(constraintErrors(form))) return;
  const id = form.dataset.id;
  // ZWEI Schreibvorgaenge hinter EINEM "Speichern": die Stammdaten und die
  // Felder. Scheitert der zweite (ein gewaehltes Feld wurde inzwischen
  // geloescht), ist der erste schon geschrieben.
  let typeSaved = false;
  const modalContext = captureModalContext();
  try {
    await api.put(`/schedule/shift-types/${id}`, formData(form));
    typeSaved = true;
    const fields = collectShiftTypeFields(form);
    if (fields) await api.put(`/schedule/shift-types/${id}/fields`, { fields });
    // Geschrieben ist: erst schliessen, dann neu bauen. Die Zeile mit dem
    // ausloesenden "Bearbeiten" entsteht dabei neu - refocusAfterRender()
    // zieht den Fokus dorthin nach statt ihn auf <body> fallen zu lassen.
    await closeModal({ force: true, context: modalContext });
    await reloadAfterSave(() => scheduleHooks.reloadAfterWrite!());
    scheduleHooks.renderPage!();
    refocusAfterRender();
    showToast(t('schedule.saved'), 'success');
  } catch (error) {
    showToast(scheduleErrorMessage(error), 'danger');
    // Halb geschrieben: die Seite unter dem Dialog zeigt den Stand des
    // Servers, nicht den von vor dem Speichern - sonst blieben Name, Zeit und
    // Farbe bis zum Neuladen verborgen geaendert. Der Dialog bleibt offen.
    if (typeSaved) {
      try { await scheduleHooks.reloadAfterWrite!(); scheduleHooks.renderPage!(); } catch { /* die Meldung oben steht schon */ }
    }
  }
}
