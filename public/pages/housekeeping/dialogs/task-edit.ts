/**
 * The edit task dialog.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { html } from 'lit-html';
import { fieldDefault, foreign } from '/utils/lit-draw.ts';
import { openModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { AREA_LIST_ID, areaDatalist, dialogBody } from '../common.ts';
import { intervalSentenceFrame } from '../frames.ts';
import { readOnly } from '../access.ts';
import { loadData, reportWriteError } from '../data.ts';
import { deleteTask, focusTaskRowAfterDelete } from '../task-actions.ts';
import { renderTasks } from '../views/tasks.ts';
import type { HousekeepingTask } from '../types.ts';

export function openTaskEditModal(task: HousekeepingTask, content: HTMLElement) {
  if (readOnly()) return;
  openModal({
    title: t('housekeeping.editTask'),
    size: 'md',
    mount: dialogBody(html`
      <form id="housekeeping-task-edit-form" class="housekeeping-worker-form" novalidate>
        <label class="housekeeping-field">
          <span>${t('housekeeping.taskName')}${foreign(REQUIRED_MARK)}</span>
          <input name="name" required maxlength="200" ${fieldDefault(task.name)}>
        </label>
        <label class="housekeeping-field">
          <span>${t('housekeeping.taskArea')}${foreign(REQUIRED_MARK)}</span>
          <input name="area" required maxlength="100" autocomplete="off" list="${AREA_LIST_ID}" ${fieldDefault(task.area ?? '')}>
          ${areaDatalist()}
        </label>
        <div class="housekeeping-field">
          <span id="housekeeping-edit-frequency-label">${t('housekeeping.taskFrequency')}${foreign(REQUIRED_MARK)}</span>
          ${intervalSentenceFrame({
            key: 'common.everyNDays', labelledBy: 'housekeeping-edit-frequency-label', count: task.frequency_days!,
            countPart: html`<input name="frequency_days" required inputmode="numeric" type="number" min="1" step="1" ${fieldDefault(String(task.frequency_days))} aria-label="${t('housekeeping.taskFrequency')}">`,
          })}
        </div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--danger-outline" type="button" data-delete-task="${task.id}"
                  aria-label="${t('common.deleteNamed', { name: task.name })}">
            <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}
          </button>
          <button class="btn btn--secondary" type="button" data-action="close-modal">${t('common.cancel')}</button>
          <button class="btn btn--primary" type="submit">${t('common.save')}</button>
        </div>
      </form>
    `),
    onSave: (panel: HTMLElement) => {
      // LOESCHEN STEHT HIER, nicht mehr in der Zeile (taskRow()): der eine
      // feste Ort am Desktop und der Tastaturweg. Der Dialog schliesst zuerst,
      // dann laeuft das widerrufbare Loeschen - der Toast traegt den Rueckweg.
      panel.querySelector('[data-delete-task]')?.addEventListener('click', () => {
        if (readOnly()) return;
        const edits = [...(content?.querySelectorAll?.('[data-edit-task]') ?? [])];
        const index = Math.max(0, edits.findIndex((el) => (el as HTMLElement).dataset.editTask === String(task.id)));
        closeModal({ force: true });
        // Die Zeile, von der der Dialog kam, gibt es nicht mehr: der Fokus
        // faellt auf den Nachbarn statt auf <body>. ERST NACH DEM NEUZEICHNEN:
        // deleteTask() klappt die Zeile aus und zeichnet danach. Ein Aufruf
        // gleich hier fand die alte Zeile noch vor, hielt den Fokus fuer heil
        // und tat nichts - und das Neuzeichnen liess ihn dann fallen.
        deleteTask(task, content, () => focusTaskRowAfterDelete(content, task.id, index));
      });
      panel.querySelector<HTMLFormElement>('#housekeeping-task-edit-form')?.addEventListener('submit', async (event) => {
        event.preventDefault();
        // Der Dialog kann vor einem Rechtewechsel aufgegangen sein: dann
        // unterbleibt der Schreibvorgang, statt am 403 zu enden.
        if (readOnly()) return;
        // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des
        // Markups melden sich am Feld (constraintErrors, components/form-feedback.ts).
        if (reportFieldErrors(constraintErrors(event.currentTarget as HTMLFormElement))) return;
        const fields = (event.currentTarget as HTMLFormElement).elements as HTMLFormControlsCollection & Record<string, HTMLInputElement>;
        const frequencyDays = Number(fields.frequency_days.value);
        if (!fields.name.value.trim() || !fields.area.value.trim() || !Number.isInteger(frequencyDays) || frequencyDays < 1) return;
        const modalContext = captureModalContext();
        try {
          await api.patch(`/housekeeping/decay-tasks/${task.id}`, {
            name: fields.name.value.trim(),
            area: fields.area.value.trim(),
            frequency_days: frequencyDays,
          });
          showToast(t('housekeeping.taskUpdatedToast'), 'success');
          await reloadAfterSave(() => loadData());
          closeModal({ force: true, context: modalContext });
          renderTasks(content);
        } catch (err) {
          await reportWriteError(err);
        }
      });
    },
  });
}
