/**
 * The completion sheet of a due tracked date ("Done").
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import { showToast } from '/utils/toast-show.ts';
import { openModal as openSharedModal, closeModal as closeSharedModal, captureModalContext } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { errorSentence, isGone } from '/utils/friendly-error.ts';
import { todayKey } from '/shared/date.ts';
import { inventoryState } from '../state.ts';
import { mayChangeItem, categoryTracksOdometer } from '../common.ts';
import { applyGone } from '../views/list.ts';
import type { InventoryItem, TrackedDate } from '../types.ts';

/**
 * Abschluss-Karte fuer eine faellige getrackte Frist ("Erledigt"): Datum
 * (Vorgabe heute), Kilometerstand, Haendler, Notiz - alle bis auf das Datum
 * optional. Eigenes kleines Formular statt buildItemForm-Musters, weil es
 * nichts mit dem Item-Formular teilt.
 * @returns {Promise<boolean>} true, wenn die Frist erledigt wurde
 */
export function openCompletionSheet(item: InventoryItem, trackedDate: TrackedDate): Promise<boolean> {
  if (!mayChangeItem(item)) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const settle = (result: boolean) => { if (!settled) { settled = true; resolve(result); } };

    // Kilometerstand nur bei odometer-tragenden Kategorien abfragen - dieselbe
    // Einschraenkung wie im Item-Formular.
    const tracksOdometer = categoryTracksOdometer(item.category);
    const view = html`
      <div class="form-group">
        <label class="form-label" for="inv-complete-date">${t('inventory.completePerformedOnLabel')}</label>
        <yuvomi-datepicker id="inv-complete-date" type="date" value="${todayKey()}"></yuvomi-datepicker>
      </div>
      ${tracksOdometer ? html`
      <div class="form-group">
        <label class="form-label" for="inv-complete-odometer">${t('inventory.odometerLabel')}</label>
        <input id="inv-complete-odometer" class="form-input" type="number" min="0" step="1" inputmode="numeric">
      </div>` : nothing}
      <div class="form-group">
        <label class="form-label" for="inv-complete-vendor">${t('inventory.vendorLabel')}</label>
        <input id="inv-complete-vendor" class="form-input" type="text">
      </div>
      <div class="form-group">
        <label class="form-label" for="inv-complete-note">${t('inventory.notesLabel')}</label>
        <textarea id="inv-complete-note" class="form-input" rows="3"></textarea>
      </div>
      <div class="modal-panel__footer modal-panel__footer--plain">
        <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
        <button type="button" class="btn btn--primary" id="inv-complete-save">${t('inventory.markDoneAction')}</button>
      </div>`;

    openSharedModal({
      title: t('inventory.completeSheetTitle', { label: trackedDate.label }),
      size: 'sm',
      mount: (body: HTMLElement) => draw(body, view),
      onSave: (panel: HTMLElement) => {
        panel.querySelector('.modal-panel__footer [data-action="close-modal"]')
          ?.addEventListener('click', () => { closeSharedModal(); });
        panel.querySelector('#inv-complete-save')!.addEventListener('click', async () => {
          const saveBtn = panel.querySelector<HTMLButtonElement>('#inv-complete-save')!;
          const performedOn = panel.querySelector<HTMLInputElement>('#inv-complete-date')!.value;
          if (!performedOn) return;
          const odometerRaw = tracksOdometer ? panel.querySelector<HTMLInputElement>('#inv-complete-odometer')!.value.trim() : '';
          const payload = {
            performed_on: performedOn,
            odometer: odometerRaw === '' ? null : Number(odometerRaw),
            vendor: panel.querySelector<HTMLInputElement>('#inv-complete-vendor')!.value.trim() || null,
            note: panel.querySelector<HTMLTextAreaElement>('#inv-complete-note')!.value.trim() || null,
          };
          saveBtn.disabled = true;
          const owner = inventoryState._container;
          const dialog = captureModalContext();
          try {
            await api.post(`/inventory/items/${item.id}/dates/${trackedDate.id}/complete`, payload);
            // ERST settle(true), DANN das Modal schliessen: das Schliessen
            // loest selbst den registrierten onClose-Callback aus (modal.js),
            // auch bei einem erfolgreichen, selbst ausgeloesten Schliessen -
            // ohne diese Reihenfolge wuerde dessen settle(false) zuerst
            // greifen (settle() ist idempotent, "wer zuerst kommt" gewinnt)
            // und der Abschluss saehe fuer den Aufrufer wie ein Abbruch aus,
            // obwohl die Frist bereits serverseitig erledigt ist.
            settle(true);
            // Nur diese Karte, nicht ein Dialog, der waehrend der Anfrage
            // aufgegangen ist (#1997).
            await closeSharedModal({ force: true, context: dialog });
            showToast(t('inventory.completed'), 'success');
          } catch (err) {
            saveBtn.disabled = false;
            showToast(errorSentence(err), 'danger');
            // Gegenstand oder Frist gibt es nicht mehr (#1909): nichts mehr zu
            // erledigen - die Karte geht zu, solange sie noch die offene ist,
            // und die Liste zeigt den aktuellen Stand.
            if (isGone(err)) {
              settle(false);
              closeSharedModal({ force: true, context: dialog });
              await applyGone(err as Parameters<typeof applyGone>[0], item.id, owner);
              refocusAfterRender();
            }
          }
        });
        if (window.lucide) window.lucide.createIcons({ el: panel });
      },
      onClose: () => settle(false),
    });
  });
}
