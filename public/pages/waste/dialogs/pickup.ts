/**
 * The one-off pickup dialog, and editing or deleting a one-off pickup from its row.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { foreign } from '/utils/lit-draw.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { todayKey } from '/shared/date.ts';
import { openModal, closeModal, captureModalContext, confirmModal, confirmOverModal, dialogInitialFocus } from '/components/modal/index.ts';
import { btnLoading, reportFieldErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { state } from '../state.ts';
import { dialogBody, typeById } from '../common.ts';
import { deleteOrAlreadyGone, reportError } from '../data.ts';
import { reloadAndRender } from '../page-mode.ts';
import { keepDialogForMissingType, typeOptionsHtml } from '../dialogs/type-select.ts';
import type { WastePickup } from '../types.ts';

// -------------------------------------------------------------------------
// One-off pickup modal
// -------------------------------------------------------------------------

export function openPickupModal(pickup: WastePickup | null = null) {
  const isEdit = !!pickup;
  // Die eigene Abfallart einer Abholung bleibt waehlbar, auch wenn sie archiviert ist.
  const ownTypeId = isEdit ? pickup.type_id : null;
  const typeOptions = typeOptionsHtml(ownTypeId, ownTypeId);

  const content = html`
    <div class="form-group">
      <label class="form-label" for="wpm-type">${t('waste.typeSelectLabel')}</label>
      <select class="form-input" id="wpm-type">${typeOptions}</select>
    </div>
    <div class="form-group">
      <label class="form-label" for="wpm-date">${t('waste.pickupDateLabel')}${foreign(REQUIRED_MARK)}</label>
      <yuvomi-datepicker required id="wpm-date" name="date" type="date" value="${pickup?.date ?? todayKey()}"></yuvomi-datepicker>
    </div>
    <div class="form-group">
      <label class="form-label" for="wpm-note">${t('waste.pickupNoteLabel')}</label>
      <textarea class="form-input" id="wpm-note" maxlength="500" .defaultValue=${pickup?.note ?? ''}></textarea>
    </div>
    <div class="modal-panel__footer modal-panel__footer--plain">
      ${isEdit ? html`<button type="button" class="btn btn--danger-outline" id="wpm-delete"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}</button>` : ''}
      <div class="modal-panel__footer-group">
        <button type="button" class="btn btn--secondary" id="wpm-cancel">${t('common.cancel')}</button>
        <button type="button" class="btn btn--primary" id="wpm-save">${isEdit ? t('common.save') : t('common.add')}</button>
      </div>
    </div>`;

  openModal({
    title: isEdit ? t('waste.editPickup') : t('waste.newPickup'),
    initialFocus: dialogInitialFocus(isEdit),
    mount: dialogBody(content),
    size: 'sm',
    onSave(panel: HTMLElement) {
      panel.querySelector('#wpm-cancel')!.addEventListener('click', () => closeModal());
      panel.querySelector('#wpm-type')!.addEventListener('change', (e) => (e.target as HTMLElement).removeAttribute('aria-invalid'));

      panel.querySelector('#wpm-delete')?.addEventListener('click', async () => {
        const modalContext = captureModalContext();
        // Der Name VOR dem Nachladen: danach kann die Art schon fehlen.
        const name = typeById(pickup!.type_id)?.name ?? '';
        const ok = await confirmOverModal(t('waste.pickupDeleteConfirm'), { danger: true, confirmLabel: t('common.delete'), detail: t('waste.pickupDeleteConfirmDetail') });
        if (!ok) return;
        try {
          await deleteOrAlreadyGone(`/waste/pickups/${pickup!.id}`, 'waste_pickup_not_found');
          closeModal({ force: true, context: modalContext });
          await reloadAndRender();
          refocusAfterRender();
          showToast(t('waste.pickupDeletedNamed', { name }), 'success');
        } catch (err) {
          reportError(err);
        }
      });

      panel.querySelector('#wpm-save')!.addEventListener('click', async () => {
        const typeSelect = panel.querySelector<HTMLSelectElement>('#wpm-type')!;
        if (!typeSelect.value) { typeSelect.focus(); return; }
        const dateField = panel.querySelector<HTMLInputElement>('#wpm-date')!;
        if (reportFieldErrors([!dateField.value && [dateField, t('waste.errorDateRequired')]])) return;
        const body = {
          type_id: Number(typeSelect.value),
          date: dateField.value,
          note: panel.querySelector<HTMLInputElement>('#wpm-note')!.value.trim() || null,
        };
        const stopLoading = btnLoading(panel.querySelector<HTMLButtonElement>('#wpm-save')!);
        const modalContext = captureModalContext();
        try {
          if (isEdit) await api.put(`/waste/pickups/${pickup!.id}`, body);
          else await api.post('/waste/pickups', body);
          closeModal({ force: true, context: modalContext });
          await reloadAfterSave(() => reloadAndRender());
          refocusAfterRender();
          showToast(typeById(body.type_id)?.name
            ? t('waste.pickupSavedNamed', { name: typeById(body.type_id)!.name })
            : t('waste.pickupSavedToast'), 'success');
        } catch (err) {
          stopLoading();
          if (await keepDialogForMissingType(err, typeSelect, ownTypeId)) return;
          reportError(err);
        }
      });
    },
  });
}

export async function loadPickupAndEdit(id: number) {
  try {
    const res = await api.get(`/waste/pickups/${id}`);
    openPickupModal(res.data);
  } catch (err) {
    reportError(err);
  }
}

export async function deletePickup(id: number, typeName: string | null = null) {
  // Der Name VOR dem Loeschen: danach steht die Abholung nicht mehr in der Liste.
  // Die Zeile reicht ihre Art mit; sonst die Abholung im Stand.
  const occ = state.occurrences.find((o) => o.origins?.some((x) => x.kind === 'one_off' && x.one_off_id === id));
  const name = typeName ?? occ?.type_name ?? typeById(occ?.type_id)?.name ?? '';
  const ok = await confirmModal(t('waste.pickupDeleteConfirm'), { danger: true, confirmLabel: t('common.delete'), detail: t('waste.pickupDeleteConfirmDetail') });
  if (!ok) return;
  try {
    await deleteOrAlreadyGone(`/waste/pickups/${id}`, 'waste_pickup_not_found');
    await reloadAndRender();
    refocusAfterRender();
    showToast(t('waste.pickupDeletedNamed', { name }), 'success');
  } catch (err) {
    reportError(err);
  }
}
