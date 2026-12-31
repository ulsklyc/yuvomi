/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { html } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw, fieldDefault, foreign } from '/utils/lit-draw.ts';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { openModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { reportFieldError } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { state } from '../state.ts';
import { checkedOf } from '../sync.ts';
import { readOnly } from '../access.ts';
import { switchList } from '../data.ts';
import { reportError } from '../errors.ts';

/**
 * Liste duplizieren (#1103) - "der Einkauf letzte Woche war gut, das meiste
 * davon wieder", ohne die alte Liste anzutasten. Kategorie und Handsortierung
 * werden serverseitig immer übernommen; nur Häkchen/Menge/Notiz sind Flags.
 *
 * Artikelzahlen für die neue Liste kommen aus den schon geladenen Artikeln der
 * QUELL-Liste statt aus einem zweiten `GET /shopping` - genau die Zahlen, die
 * gleich kopiert werden, sind bereits im Client, ein Neuladen der ganzen
 * Listen-Übersicht dafür wäre eine Anfrage für eine Antwort, die schon da ist.
 */
export async function openDuplicateListDialog(container: HTMLElement) {
  if (readOnly()) return;
  const source = state.activeList;
  if (!source) return;

  const view = html`
      <div class="form-group">
        <label class="form-label" for="duplicate-list-name">${t('shopping.duplicateListNameLabel')}</label>
        <input class="form-input" type="text" id="duplicate-list-name"
               ${fieldDefault(t('shopping.duplicateDefaultName', { name: source.name }))} autocomplete="off">
      </div>
      <div class="form-group">
        ${foreign(formSwitchRowHtml({ label: t('shopping.duplicateResetChecked'), checked: true, attrs: { id: 'duplicate-reset-checked' } }))}
      </div>
      <div class="form-group">
        ${foreign(formSwitchRowHtml({ label: t('shopping.duplicateKeepQuantities'), checked: true, attrs: { id: 'duplicate-keep-quantities' } }))}
      </div>
      <div class="form-group">
        ${foreign(formSwitchRowHtml({ label: t('shopping.duplicateKeepNotes'), checked: true, attrs: { id: 'duplicate-keep-notes' } }))}
      </div>
      <div class="modal-panel__footer modal-panel__footer--plain">
        <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
        <button type="button" class="btn btn--primary" id="duplicate-list-confirm">${t('shopping.duplicateSubmit')}</button>
      </div>`;

  openModal({
    title: t('shopping.duplicateListTitle', { name: source.name }),
    mount: (body: HTMLElement) => draw(body, view),
    onSave(panel) {
      panel.querySelector('#duplicate-list-confirm').addEventListener('click', async (event: any) => {
        const btn = event.currentTarget;
        const name = panel.querySelector('#duplicate-list-name').value.trim();
        if (!name) {
          reportFieldError(panel.querySelector('#duplicate-list-name'), t('common.nameRequired'));
          return;
        }
        const resetChecked   = panel.querySelector('#duplicate-reset-checked').checked;
        const keepQuantities = panel.querySelector('#duplicate-keep-quantities').checked;
        const keepNotes      = panel.querySelector('#duplicate-keep-notes').checked;

        const modalContext = captureModalContext();
        btn.disabled = true;
        try {
          const data = await api.post(`/shopping/${source.id}/duplicate`, {
            name, resetChecked, keepQuantities, keepNotes,
          });
          const itemTotal   = state.items.length;
          const itemChecked = resetChecked ? 0 : state.items.filter(checkedOf).length;
          state.lists.push({ ...data.data, item_total: itemTotal, item_checked: itemChecked });
          closeModal({ force: true, context: modalContext });
          await switchList(data.data.id, container);
          refocusAfterRender();
        } catch (err) {
          reportError(err, container, 'shopping.duplicateError');
          btn.disabled = false;
        }
      });
    },
  });
}
