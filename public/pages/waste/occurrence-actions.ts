/**
 * Moving, skipping and restoring one calculated occurrence.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { openModal, closeModal, captureModalContext, confirmModal } from '/components/modal/index.ts';
import { btnLoading, reportFieldErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { state } from './state.ts';
import { dialogBody, scheduleSavedSentence } from './common.ts';
import { deleteOrAlreadyGone, reportError } from './data.ts';
import { reloadAndRender } from './page-mode.ts';

export function findScheduleOrigin(occurrenceKey: string | undefined, occurrences = state.occurrences) {
  const occ = occurrences.find((o) => o.key === occurrenceKey);
  const origin = occ?.origins.find((o) => o.kind === 'schedule');
  if (!occ || !origin) return null;
  return { occ, scheduleId: origin.schedule_id, originalDate: origin.original_date ?? occ.date_key };
}

// PUT .../overrides/{originalDate} takes the whole override (#2810), `note`
// included. The occurrence list carries no override note and the page never
// writes one, so both callers send `note: null`, the same value the route
// stored for a left-out note before.
export async function moveOccurrence(occurrenceKey: string | undefined) {
  const found = findScheduleOrigin(occurrenceKey);
  if (!found) return;

  const content = html`
    <div class="form-group">
      <label class="form-label" for="wmm-date">${t('waste.moveNewDateLabel')}</label>
      <yuvomi-datepicker required id="wmm-date" name="date" type="date" value="${found.occ.date_key}"></yuvomi-datepicker>
    </div>
    <div class="modal-panel__footer modal-panel__footer--plain">
      <div></div>
      <div class="modal-panel__footer-group">
        <button class="btn btn--secondary" id="wmm-cancel">${t('common.cancel')}</button>
        <button class="btn btn--primary" id="wmm-save">${t('common.save')}</button>
      </div>
    </div>`;

  openModal({
    title: t('waste.moveModalTitle'),
    mount: dialogBody(content),
    size: 'sm',
    onSave(panel: HTMLElement) {
      panel.querySelector('#wmm-cancel')!.addEventListener('click', () => closeModal());
      panel.querySelector('#wmm-save')!.addEventListener('click', async () => {
        const dateField = panel.querySelector<HTMLInputElement>('#wmm-date')!;
        const newDate = dateField.value;
        if (reportFieldErrors([!newDate && [dateField, t('waste.errorDateRequired')]])) return;
        const stopLoading = btnLoading(panel.querySelector<HTMLButtonElement>('#wmm-save')!);
        const modalContext = captureModalContext();
        try {
          await api.put(`/waste/schedules/${found.scheduleId}/overrides/${found.originalDate}`, { replacement_date: newDate, note: null });
          closeModal({ force: true, context: modalContext });
          await reloadAfterSave(() => reloadAndRender());
          refocusAfterRender();
          showToast(scheduleSavedSentence(found.occ.type_name), 'success');
        } catch (err) {
          stopLoading();
          reportError(err);
        }
      });
    },
  });
}

export async function skipOccurrence(occurrenceKey: string | undefined) {
  const found = findScheduleOrigin(occurrenceKey);
  if (!found) return;
  const ok = await confirmModal(t('waste.skipConfirm'), { confirmLabel: t('waste.skipAction') });
  if (!ok) return;
  try {
    await api.put(`/waste/schedules/${found.scheduleId}/overrides/${found.originalDate}`, { replacement_date: null, note: null });
    await reloadAfterSave(() => reloadAndRender());
    refocusAfterRender();
    showToast(scheduleSavedSentence(found.occ.type_name), 'success');
  } catch (err) {
    reportError(err);
  }
}

export async function restoreOccurrence(occurrenceKey: string | undefined) {
  const found = findScheduleOrigin(occurrenceKey);
  if (!found) return;
  try {
    await deleteOrAlreadyGone(`/waste/schedules/${found.scheduleId}/overrides/${found.originalDate}`, 'waste_override_not_found');
    await reloadAndRender();
    showToast(scheduleSavedSentence(found.occ.type_name), 'success');
  } catch (err) {
    reportError(err);
  }
}
