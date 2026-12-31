/**
 * The URL source assistant.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { fieldDefault } from '/utils/lit-draw.ts';
import { openModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { btnLoading } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { fetchFailureSentence } from '../views/sources.ts';
import { reloadAndRender } from '../page-mode.ts';
import type { ApiErrorLike } from '../types.ts';
import { dialogBody } from '../common.ts';

/** The refresh-interval field is minutes; keep it inside waste-url-source.js's own bounds so an obviously-wrong value fails client-side with the same message the server would give. */
const URL_SOURCE_MIN_INTERVAL_MINUTES = 60;

const URL_SOURCE_MAX_INTERVAL_MINUTES = 43_200;

const URL_SOURCE_DEFAULT_INTERVAL_MINUTES = 1440;

/** Welches Feld des Dialogs ein Grund meint - dorthin geht nach dem Fehler der Fokus. */
const URL_SOURCE_ERROR_FIELDS = new Map([
  ['waste_source_url_invalid', '#wurl-url'],
  ['waste_source_url_not_https', '#wurl-url'],
  ['waste_source_interval_invalid', '#wurl-interval'],
]);

export function openUrlSourceWizard() {
  const content = html`
    <div class="form-group">
      <label class="form-label" for="wurl-name">${t('waste.importNameLabel')}</label>
      <input type="text" class="form-input" id="wurl-name" maxlength="150" placeholder="${t('waste.importNamePlaceholder')}">
    </div>
    <div class="form-group">
      <label class="form-label" for="wurl-url">${t('waste.sourceUrlLabel')}</label>
      <input type="url" class="form-input" id="wurl-url" placeholder="https://" autocomplete="off">
    </div>
    <div class="form-group">
      <label class="form-label" for="wurl-interval">${t('waste.refreshIntervalMinutesLabel')}</label>
      <input type="number" class="form-input" id="wurl-interval" min="${URL_SOURCE_MIN_INTERVAL_MINUTES}"
        max="${URL_SOURCE_MAX_INTERVAL_MINUTES}" step="1" ${fieldDefault(String(URL_SOURCE_DEFAULT_INTERVAL_MINUTES))}>
    </div>
    <div class="form-error" id="wurl-error" role="alert" hidden></div>
    <div class="modal-panel__footer modal-panel__footer--plain">
      <div></div>
      <div class="modal-panel__footer-group">
        <button class="btn btn--secondary" id="wurl-cancel">${t('common.cancel')}</button>
        <button class="btn btn--primary" id="wurl-save">${t('common.add')}</button>
      </div>
    </div>`;

  openModal({
    title: t('waste.urlSourceModalTitle'),
    mount: dialogBody(content),
    size: 'md',
    onSave(panel: HTMLElement) {
      const errorEl = panel.querySelector<HTMLElement>('#wurl-error')!;
      const showError = (msg: string) => { errorEl.textContent = msg; errorEl.hidden = false; };

      panel.querySelector('#wurl-cancel')!.addEventListener('click', () => closeModal());

      panel.querySelector('#wurl-save')!.addEventListener('click', async () => {
        errorEl.hidden = true;
        const name = panel.querySelector<HTMLInputElement>('#wurl-name')!.value.trim() || t('waste.importDefaultSourceName');
        const urlField = panel.querySelector<HTMLInputElement>('#wurl-url')!;
        const url = urlField.value.trim();
        const refreshIntervalMinutes = Number(panel.querySelector<HTMLInputElement>('#wurl-interval')!.value);
        if (!url) { showError(t('waste.errorSourceUrlInvalid')); urlField.focus(); return; }

        const btn = panel.querySelector<HTMLButtonElement>('#wurl-save')!;
        const stopLoading = btnLoading(btn);
        const modalContext = captureModalContext();
        try {
          const res = await api.post('/waste/sources', { name, url, refresh_interval_minutes: refreshIntervalMinutes });
          closeModal({ force: true, context: modalContext });
          await reloadAfterSave(() => reloadAndRender());
          refocusAfterRender();
          if (res.data.outcome === 'committed') {
            const { added, changed, removed } = res.data.diff;
            showToast(t('waste.importCommittedToast', { added, changed, removed }), 'success');
          } else if (res.data.outcome === 'needs_mapping') {
            showToast(t('waste.sourceNeedsMappingToast'), 'default');
          } else if (res.data.outcome === 'error') {
            showToast(fetchFailureSentence(res.data), 'danger');
          }
        } catch (err) {
          stopLoading();
          showError(errorSentence(err, 'common.unknownError'));
          // Der Fokus geht an das Feld, das der Satz meint.
          const field = URL_SOURCE_ERROR_FIELDS.get((err as ApiErrorLike)?.data?.reason as string);
          if (field) panel.querySelector<HTMLElement>(field)!.focus();
        }
      });
    },
  });
}
