/**
 * The personal reminder settings dialog.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { formSwitchRowHtml } from '/settings/components.js';
import { openModal, closeModal, captureModalContext, captureOpenContext, isModalContextCurrent, btnLoading } from '/components/modal.js';
import { reportError } from '../data.ts';

// -------------------------------------------------------------------------
// Reminder settings (#1063 Phase 8) - personal, per-type
// -------------------------------------------------------------------------

function reminderSettingRowHtml(setting) {
  return `
    <div class="waste-reminder-setting-row" data-type-id="${setting.type_id}">
      ${formSwitchRowHtml({ label: setting.type_name, checked: Boolean(setting.enabled), attrs: { 'data-role': 'reminder-enabled' } })}
      <div class="waste-reminder-setting-row__fields"${setting.enabled ? '' : ' hidden'}>
        <label class="form-label" for="rem-offset-${setting.type_id}">${t('waste.reminderOffsetDaysLabel')}</label>
        <input type="number" class="form-input" id="rem-offset-${setting.type_id}" data-role="reminder-offset"
          min="0" max="14" step="1" value="${setting.offset_days}">
        <label class="form-label" for="rem-time-${setting.type_id}">${t('waste.reminderDeliveryTimeLabel')}</label>
        <input type="time" class="form-input" id="rem-time-${setting.type_id}" data-role="reminder-time" value="${esc(setting.delivery_time)}">
      </div>
    </div>`;
}


export async function openReminderSettingsModal() {
  // Kommen die Einstellungen erst, nachdem der Nutzer einen anderen Dialog
  // geoeffnet oder die Seite verlassen hat, geht dieser Dialog nicht mehr auf (#1997).
  const context = captureOpenContext();
  let settings;
  try {
    settings = (await api.get('/waste/reminder-settings')).data;
  } catch (err) {
    reportError(err);
    return;
  }
  if (!isModalContextCurrent(context)) return;

  const content = settings.length
    ? `<div id="rem-rows">${settings.map(reminderSettingRowHtml).join('')}</div>`
    : `<p>${esc(t('waste.emptyTypesTitle'))}</p>`;

  openModal({
    title: t('waste.reminderSettingsModalTitle'),
    content: `${content}
      <div class="modal-panel__footer modal-panel__footer--plain">
        <div></div>
        <div class="modal-panel__footer-group">
          <button class="btn btn--secondary" id="rem-cancel">${t('common.cancel')}</button>
          <button class="btn btn--primary" id="rem-save">${t('common.save')}</button>
        </div>
      </div>`,
    size: 'md',
    onSave(panel) {
      panel.querySelector('#rem-cancel')?.addEventListener('click', () => closeModal());

      panel.addEventListener('change', (e) => {
        if (e.target.dataset.role !== 'reminder-enabled') return;
        const row = e.target.closest('.waste-reminder-setting-row');
        row.querySelector('.waste-reminder-setting-row__fields').hidden = !e.target.checked;
      });

      panel.querySelector('#rem-save')?.addEventListener('click', async () => {
        const btn = panel.querySelector('#rem-save');
        const stopLoading = btnLoading(btn);
        const modalContext = captureModalContext();
        try {
          for (const row of panel.querySelectorAll('.waste-reminder-setting-row')) {
            const typeId = Number(row.dataset.typeId);
            const original = settings.find((s) => s.type_id === typeId);
            const enabled = row.querySelector('[data-role="reminder-enabled"]').checked;
            const offsetDays = Number(row.querySelector('[data-role="reminder-offset"]').value);
            const deliveryTime = row.querySelector('[data-role="reminder-time"]').value;
            if (original.enabled === enabled && original.offset_days === offsetDays && original.delivery_time === deliveryTime) continue;
            await api.put(`/waste/reminder-settings/${typeId}`, { enabled, offset_days: offsetDays, delivery_time: deliveryTime });
          }
          closeModal({ force: true, context: modalContext });
          window.yuvomi?.showToast(t('waste.reminderSettingsSavedToast'), 'success');
        } catch (err) {
          stopLoading();
          reportError(err);
        }
      });
    },
  });
}
