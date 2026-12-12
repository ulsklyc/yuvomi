/**
 * Pocket money: a request to pay out or to spend.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { openModal, closeModal, captureModalContext, refocusAfterRender } from '/components/modal.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';
import { rewardsHooks } from '../state.ts';
import { rewardsErrorSentence, toast, readOnly, content } from '../common.ts';
import { fmtMoney, moneyAccount, readMoneyAmount, moneyAmountField, decimalToMinor } from './format.ts';

/* ABHEBEN ODER EINZAHLEN: EINE ANFRAGE, KEINE BUCHUNG. Sie geht ueber
 * denselben Weg wie das Einloesen einer Praemie (`POST /rewards/redemptions`)
 * und wartet immer auf die Eltern. Der Dialog sagt das, bevor das Kind tippt -
 * sonst sieht ein unveraendertes Guthaben nach dem Absenden wie ein Fehler aus. */
export function openMoneyRequestModal(kind, memberId) {
  if (readOnly()) return;
  const account = moneyAccount(memberId);
  if (!account) return;
  const withdrawal = kind === 'withdrawal';
  openModal({
    title: t(withdrawal ? 'rewards.money.withdraw' : 'rewards.money.deposit'),
    content: `
      <form id="rw-money-request-form" novalidate>
        <div class="rw-redeem-summary">
          <div class="rw-redeem-summary__row"><span>${esc(t('rewards.money.title'))}</span><strong>${esc(fmtMoney(account.balance_minor, account))}</strong></div>
        </div>
        ${moneyAmountField('rw-money-amount', '', account)}
        <div class="form-group">
          <label class="label" for="rw-money-note">${esc(t('rewards.noteOptional'))}</label>
          <input class="input" id="rw-money-note" maxlength="500">
        </div>
        <p class="rw-hint">${esc(t('rewards.money.requestHint'))}</p>
        <div id="rw-money-error" class="form-error" role="alert" hidden></div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" data-action="close-modal">${esc(t('common.cancel'))}</button>
          <button type="submit" class="btn btn--primary" id="rw-money-submit">${esc(t('rewards.requestAction'))}</button>
        </div>
      </form>`,
    onSave: (panel) => {
      const errEl = panel.querySelector('#rw-money-error');
      const submit = panel.querySelector('#rw-money-submit');
      const input = panel.querySelector('#rw-money-amount');
      panel.querySelector('#rw-money-request-form').addEventListener('submit', async (e) => {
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
            kind, amount, note: panel.querySelector('#rw-money-note').value.trim() || undefined,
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
