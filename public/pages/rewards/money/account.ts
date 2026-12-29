/**
 * Pocket money: opening and closing an account.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { openModal, closeModal, captureModalContext, beginModalOpen, confirmModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { rewardsHooks } from '../state.ts';
import { rewardsErrorSentence, deleteUnlessGone, toast, isAdmin, readOnly, dialogBody } from '../common.ts';
import { moneyCandidates } from './format.ts';
import type { MoneyAccount } from '../types.ts';

/* KONTO EROEFFNEN - ohne Plan und ohne Buchung. Bis hierher entstand ein Konto
 * in der Oberflaeche nur ueber einen Plan (notfalls einen pausierten). Jetzt
 * waehlen die Eltern ein Mitglied, das noch keines hat; das Kind sieht sein
 * Konto danach mit Saldo null und kann eine Einzahlung anfragen. Plan und
 * Buchung haengen danach an der Zeile. */
export function openMoneyAccountModal() {
  if (readOnly() || !isAdmin()) return;
  const candidates = moneyCandidates();
  if (!candidates.length) return;
  openModal({
    title: t('rewards.money.setUp'),
    mount: dialogBody(html`
      <form id="rw-account-form" novalidate>
        <div class="form-group">
          <label class="label" for="rw-account-member">${t('rewards.member')}</label>
          <select class="input" id="rw-account-member">
            ${candidates.map((m) => html`<option value=${m.id}>${m.display_name}</option>`)}
          </select>
        </div>
        <div id="rw-money-error" class="form-error" role="alert" hidden></div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary" id="rw-money-submit">${t('rewards.money.openAccount')}</button>
        </div>
      </form>`),
    onSave: (panel: HTMLElement) => {
      const errEl = panel.querySelector('#rw-money-error') as HTMLElement;
      const submit = panel.querySelector('#rw-money-submit') as HTMLButtonElement;
      (panel.querySelector('#rw-account-form') as HTMLFormElement).addEventListener('submit', async (e) => {
        e.preventDefault();
        errEl.hidden = true;
        const modalContext = captureModalContext();
        submit.disabled = true;
        try {
          await api.post('/rewards/money/accounts', { user_id: Number((panel.querySelector('#rw-account-member') as HTMLSelectElement).value) });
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

/* KONTO SCHLIESSEN. Nur ein leeres Konto traegt den Knopf; ob es leer ist, hat
 * der Server gesagt (`closable`) und prueft er beim Schliessen noch einmal -
 * dazwischen kann eine Anfrage eingegangen sein. Kein `danger`: der Verlauf
 * bleibt, und das Konto laesst sich neu eroeffnen. */
export async function closeMoneyAccount(account: MoneyAccount | null) {
  if (readOnly() || !isAdmin() || !account) return;
  const ok = await confirmModal(t('rewards.money.confirmCloseAccount', { name: account.display_name }),
    { confirmLabel: t('rewards.money.closeAccount'), detail: t('rewards.money.closeAccountDetail') });
  if (!ok) return;
  const wish = beginModalOpen();
  try {
    await deleteUnlessGone(`/rewards/money/accounts/${account.id}`, 'rewards_money_account_not_found');
    toast(t('rewards.toastSaved'), 'default');
  } catch (err) {
    // Als Dialog nur im Kontext von vor der Anfrage, sonst als Toast (#2134).
    if (!wish.aborted) await confirmModal(rewardsErrorSentence(err), { confirmLabel: t('rewards.gotIt') });
    else toast(rewardsErrorSentence(err), 'danger');
  }
  await rewardsHooks.refreshActiveTab();
  refocusAfterRender();
}
