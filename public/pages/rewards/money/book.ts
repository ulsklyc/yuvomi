/**
 * Pocket money: a booking by a parent.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { openModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { rewardsHooks } from '../state.ts';
import { rewardsErrorSentence, toast, isAdmin, readOnly, dialogBody } from '../common.ts';
import { fmtMoney, moneyAccount, readMoneyAmount, moneyAmountField } from './format.ts';

/* ELTERN BUCHEN DIREKT, in beide Richtungen - ohne Anfrage. */
export function openMoneyBookModal(memberId: number) {
  if (readOnly() || !isAdmin()) return;
  const account = moneyAccount(memberId);
  if (!account) return;
  openModal({
    // Ein ehemaliges Konto wird nur noch ausgezahlt: der Dialog bietet die
    // Gutschrift gar nicht erst an (der Server wiese sie ab).
    title: `${t(account.former ? 'rewards.money.debit' : 'rewards.money.book')} · ${account.display_name}`,
    mount: dialogBody(html`
      <form id="rw-money-book-form" novalidate>
        <div class="rw-redeem-summary">
          <div class="rw-redeem-summary__row"><span>${t('rewards.money.title')}</span><strong>${fmtMoney(account.balance_minor, account)}</strong></div>
        </div>
        ${account.former ? html`<input type="hidden" id="rw-money-direction" value="debit">` : html`
        <div class="form-group">
          <label class="label" for="rw-money-direction">${t('rewards.money.book')}</label>
          <select class="input" id="rw-money-direction">
            <option value="credit">${t('rewards.money.credit')}</option>
            <option value="debit">${t('rewards.money.debit')}</option>
          </select>
        </div>`}
        ${moneyAmountField('rw-money-amount', '', account)}
        <div class="form-group">
          <label class="label" for="rw-money-reason">${t('rewards.reasonOptional')}</label>
          <input class="input" id="rw-money-reason" maxlength="200">
        </div>
        <div id="rw-money-error" class="form-error" role="alert" hidden></div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary" id="rw-money-submit">${t('common.save')}</button>
        </div>
      </form>`),
    onSave: (panel: HTMLElement) => {
      const errEl = panel.querySelector('#rw-money-error') as HTMLElement;
      const submit = panel.querySelector('#rw-money-submit') as HTMLButtonElement;
      const input = panel.querySelector('#rw-money-amount') as HTMLInputElement;
      (panel.querySelector('#rw-money-book-form') as HTMLFormElement).addEventListener('submit', async (e) => {
        e.preventDefault();
        errEl.hidden = true;
        const amount = readMoneyAmount(input, errEl, account);
        if (amount == null) return;
        const modalContext = captureModalContext();
        submit.disabled = true;
        try {
          await api.post('/rewards/money/entries', {
            user_id: account.id, amount,
            direction: (panel.querySelector('#rw-money-direction') as HTMLInputElement | HTMLSelectElement).value,
            reason: (panel.querySelector('#rw-money-reason') as HTMLInputElement).value.trim() || undefined,
          });
          closeModal({ force: true, context: modalContext });
          toast(t('rewards.toastSaved'));
          await reloadAfterSave(() => rewardsHooks.refreshActiveTab());
          refocusAfterRender();
        } catch (err) {
          errEl.textContent = rewardsErrorSentence(err);
          errEl.hidden = false;
          submit.disabled = false;
        }
      });
    },
  });
}
