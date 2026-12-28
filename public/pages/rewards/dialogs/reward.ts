/**
 * The reward dialog: a new reward or an edit of one.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { REQUIRED_MARK } from '/utils/html.ts';
import { fieldDefault, foreign } from '/utils/lit-draw.ts';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { openModal, closeModal, captureModalContext, confirmOverModal, dialogInitialFocus } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { rewardsHooks } from '../state.ts';
import { rewardsErrorSentence, deleteUnlessGone, toast, readOnly, dialogBody } from '../common.ts';
import type { RewardInput, RewardItem } from '../types.ts';

export function openRewardModal(item?: RewardItem | null) {
  if (readOnly()) return;
  const isEdit = !!item;
  openModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('rewards.editReward') : t('rewards.addReward'),
    initialFocus: dialogInitialFocus(isEdit),
    mount: dialogBody(html`
      <form id="rw-reward-form" novalidate>
        <div class="modal-grid modal-grid--2">
          <div class="form-group" style="flex:0 0 88px">
            <label class="label" for="rw-reward-icon">${t('rewards.iconLabel')}</label>
            <input class="input rw-emoji-input" id="rw-reward-icon" maxlength="4" ${fieldDefault(item?.icon ?? '')} placeholder="🎁">
          </div>
          <div class="form-group">
            <label class="label" for="rw-reward-name">${t('rewards.nameLabel')}${foreign(REQUIRED_MARK)}</label>
            <input class="input" id="rw-reward-name" required maxlength="120" ${fieldDefault(item?.name ?? '')} placeholder="${t('rewards.namePlaceholder')}">
          </div>
        </div>
        <div class="form-group">
          <label class="label" for="rw-reward-cost">${t('rewards.costLabel')}${foreign(REQUIRED_MARK)}</label>
          <input class="input" id="rw-reward-cost" type="number" inputmode="numeric" min="1" step="1" required ${fieldDefault(String(item?.cost ?? ''))} placeholder="100">
        </div>
        <div class="form-group">
          <label class="label" for="rw-reward-quantity">${t('rewards.quantityLabel')}</label>
          <input class="input" id="rw-reward-quantity" type="number" inputmode="numeric" min="1" step="1" ${fieldDefault(String(item?.quantity ?? ''))}>
          <p class="rw-hint">${t('rewards.quantityHint')}</p>
        </div>
        <div class="form-group">
          <label class="label" for="rw-reward-desc">${t('rewards.descLabel')}</label>
          <textarea class="input" id="rw-reward-desc" rows="2" maxlength="500" placeholder="${t('rewards.descPlaceholder')}" .defaultValue=${item?.description ?? ''}></textarea>
        </div>
        ${isEdit ? html`
          ${foreign(formSwitchRowHtml({ label: t('rewards.activeLabel'), checked: item.is_active !== 0, attrs: { id: 'rw-reward-active' } }))}` : nothing}
        <div id="rw-reward-error" class="form-error" role="alert" hidden></div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          ${isEdit ? html`<button type="button" class="btn btn--danger-outline" id="rw-reward-delete">${t('common.delete')}</button>` : nothing}
          <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary" id="rw-reward-submit">${isEdit ? t('common.save') : t('common.add')}</button>
        </div>
      </form>`),
    onSave: (panel: HTMLElement) => {
      panel.querySelector('#rw-reward-delete')?.addEventListener('click', async () => {
        // confirmOverModal statt confirmModal: „Abbrechen" gibt das Belohnungs-
        // Formular unverändert zurück; bestätigt schliesst es die Frage selbst.
        const ok = await confirmOverModal(t('rewards.confirmDeleteReward', { reward: item!.name }),
          { confirmLabel: t('common.delete'), danger: true, detail: t('rewards.confirmDeleteRewardDetail') });
        if (!ok) return;
        // Bis #1909 ohne `catch`: ein Scheitern wurde zur unbehandelten
        // Rejection und zeigte den Text des Servers. Schon geloescht ist erledigt.
        try {
          await deleteUnlessGone(`/rewards/catalog/${item!.id}`, 'rewards_reward_not_found');
        } catch (err) {
          const errEl = panel.querySelector('#rw-reward-error') as HTMLElement;
          errEl.textContent = rewardsErrorSentence(err); errEl.hidden = false;
          return;
        }
        toast(t('rewards.toastRewardDeleted'), 'default');
        await rewardsHooks.refreshActiveTab();
        refocusAfterRender();
      });
      (panel.querySelector('#rw-reward-form') as HTMLFormElement).addEventListener('submit', async (e) => {
        e.preventDefault();
        const errEl = panel.querySelector('#rw-reward-error') as HTMLElement;
        const submit = panel.querySelector('#rw-reward-submit') as HTMLButtonElement;
        const name = (panel.querySelector('#rw-reward-name') as HTMLInputElement).value.trim();
        const cost = Math.trunc(Number((panel.querySelector('#rw-reward-cost') as HTMLInputElement).value));
        if (!name) { errEl.textContent = t('rewards.nameRequired'); errEl.hidden = false; return; }
        if (!Number.isFinite(cost) || cost < 1) { errEl.textContent = t('rewards.costRequired'); errEl.hidden = false; return; }
        // Leeres Feld heisst „unbegrenzt" und geht als `null` hinaus - dieselbe
        // Lesart, die der Server fuer Icon und Beschreibung fuehrt: das
        // Formular schickt immer alle Felder, und `null` ist dort das Leeren.
        const quantityRaw = (panel.querySelector('#rw-reward-quantity') as HTMLInputElement).value.trim();
        const quantity = quantityRaw === '' ? null : Math.trunc(Number(quantityRaw));
        if (quantity !== null && (!Number.isFinite(quantity) || quantity < 1)) {
          errEl.textContent = t('rewards.quantityInvalid'); errEl.hidden = false; return;
        }
        const body: RewardInput = {
          name,
          cost,
          quantity,
          icon: (panel.querySelector('#rw-reward-icon') as HTMLInputElement).value.trim() || null,
          description: (panel.querySelector('#rw-reward-desc') as HTMLTextAreaElement).value.trim() || null,
        };
        if (isEdit) body.is_active = (panel.querySelector('#rw-reward-active') as HTMLInputElement).checked;
        const modalContext = captureModalContext();
        submit.disabled = true; errEl.hidden = true;
        try {
          if (isEdit) await api.patch(`/rewards/catalog/${item.id}`, body);
          else await api.post('/rewards/catalog', body);
          closeModal({ force: true, context: modalContext });
          toast(t('rewards.toastSaved'));
          await reloadAfterSave(() => rewardsHooks.refreshActiveTab());
          refocusAfterRender();
        } catch (err) {
          errEl.textContent = rewardsErrorSentence(err); errEl.hidden = false; submit.disabled = false;
        }
      });
    },
  });
}
