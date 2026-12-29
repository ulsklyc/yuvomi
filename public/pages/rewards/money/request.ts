/**
 * Pocket money: a request to pay out or to spend.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { openModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { rewardsHooks } from '../state.ts';
import { rewardsErrorSentence, toast, readOnly, dialogBody } from '../common.ts';
import { fmtMoney, moneyAccount, readMoneyAmount, moneyAmountField, decimalToMinor } from './format.ts';

/* ABHEBEN ODER EINZAHLEN: EINE ANFRAGE, KEINE BUCHUNG. Sie geht ueber
 * denselben Weg wie das Einloesen einer Praemie (`POST /rewards/redemptions`)
 * und wartet immer auf die Eltern. Der Dialog sagt das, bevor das Kind tippt -
 * sonst sieht ein unveraendertes Guthaben nach dem Absenden wie ein Fehler aus. */
export function openMoneyRequestModal(kind: 'withdrawal' | 'deposit', memberId: number) {
  if (readOnly()) return;
  const account = moneyAccount(memberId);
  if (!account) return;
  const withdrawal = kind === 'withdrawal';
  openModal({
    title: t(withdrawal ? 'rewards.money.withdraw' : 'rewards.money.deposit'),
    mount: dialogBody(html`
      <form id="rw-money-request-form" novalidate>
        <div class="rw-redeem-summary">
          <div class="rw-redeem-summary__row"><span>${t('rewards.money.title')}</span><strong>${fmtMoney(account.balance_minor, account)}</strong></div>
        </div>
        ${moneyAmountField('rw-money-amount', '', account)}
        <div class="form-group">
          <label class="label" for="rw-money-note">${t('rewards.noteOptional')}</label>
          <input class="input" id="rw-money-note" maxlength="500">
        </div>
        <p class="rw-hint">${t('rewards.money.requestHint')}</p>
        <div id="rw-money-error" class="form-error" role="alert" hidden></div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary" id="rw-money-submit">${t('rewards.requestAction')}</button>
        </div>
      </form>`),
    onSave: (panel: HTMLElement) => {
      const errEl = panel.querySelector('#rw-money-error') as HTMLElement;
      const submit = panel.querySelector('#rw-money-submit') as HTMLButtonElement;
      const input = panel.querySelector('#rw-money-amount') as HTMLInputElement;
      (panel.querySelector('#rw-money-request-form') as HTMLFormElement).addEventListener('submit', async (e) => {
        e.preventDefault();
        errEl.hidden = true;
        const amount = readMoneyAmount(input, errEl, account);
        if (amount == null) return;
        // Der Server prueft die Deckung (zweimal); hier steht nur der fruehe Satz.
        if (withdrawal && decimalToMinor(amount, account) > account.balance_minor) {
          errEl.textContent = t('rewards.money.insufficient'); errEl.hidden = false; return;
        }
        const modalContext = captureModalContext();
        submit.disabled = true;
        try {
          await api.post('/rewards/redemptions', {
            kind, amount, note: (panel.querySelector('#rw-money-note') as HTMLInputElement).value.trim() || undefined,
          });
          closeModal({ force: true, context: modalContext });
          toast(t('rewards.toastRequested'));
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
