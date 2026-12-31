/**
 * Pocket money: the recurring plan of an account.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { api } from '/api.js';
import { t, getLocale } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { foreign, type Markup } from '/utils/lit-draw.ts';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { openModal, closeModal, captureModalContext, beginModalOpen, confirmModal, confirmOverModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { rewardsHooks } from '../state.ts';
import { rewardsErrorSentence, deleteUnlessGone, toast, isAdmin, readOnly, dialogBody } from '../common.ts';
import { minorToAmountInput, moneyAccount, readMoneyAmount, moneyAmountField } from './format.ts';
import type { MoneyAccount } from '../types.ts';

/** Wochentagsnamen in der Sprache der Oberflaeche, 1 = Montag bis 7 = Sonntag. */
function weekdayOptions(selected: number): Markup[] {
  const names = new Intl.DateTimeFormat(getLocale(), { weekday: 'long', timeZone: 'UTC' });
  // Der 1. Januar 2024 war ein Montag.
  return [1, 2, 3, 4, 5, 6, 7].map((day) => {
    const label = names.format(new Date(Date.UTC(2024, 0, day)));
    return html`<option value=${day} ?selected=${day === selected}>${label}</option>`;
  });
}

/* DER PLAN: Betrag, Rhythmus und der Tag, den die Eltern waehlen. Ohne
 * `memberId` eroeffnet der Dialog ein Konto - dann steht die Person zur Wahl,
 * aus den Mitgliedern, die noch keins haben. */
export function openMoneyPlanModal(memberId: number) {
  if (readOnly() || !isAdmin()) return;
  // Ein Plan gehoert zu einem Konto, das es gibt: eroeffnet wird es ueber
  // "Konto eroeffnen" (`openMoneyAccountModal`), nicht mehr ueber diesen Dialog.
  const account = moneyAccount(memberId);
  // Ein ehemaliges Konto behaelt seinen Plan pausiert - kein Dialog dafuer.
  if (!account || account.former) return;
  const plan = account.plan || null;
  // In welcher Waehrung dieser Plan rechnet: in seiner eigenen, sonst in der
  // des Kontos.
  const planCtx = plan || account;
  const frequency = plan?.frequency || 'weekly';
  const weekday = plan?.frequency === 'weekly' ? plan.anchor_day : 1;
  const monthDay = plan?.frequency === 'monthly' ? plan.anchor_day : 1;
  const days = Array.from({ length: 31 }, (_, i) => i + 1)
    .map((day) => html`<option value=${day} ?selected=${day === monthDay}>${day}</option>`);
  openModal({
    title: `${t('rewards.money.planTitle')} · ${account.display_name}`,
    mount: dialogBody(html`
      <form id="rw-plan-form" novalidate>
        ${moneyAmountField('rw-money-amount', plan ? minorToAmountInput(plan.amount_minor, plan) : '', planCtx)}
        <div class="form-group">
          <label class="label" for="rw-plan-frequency">${t('rewards.money.frequency')}</label>
          <select class="input" id="rw-plan-frequency">
            <option value="weekly" ?selected=${frequency === 'weekly'}>${t('rewards.money.weekly')}</option>
            <option value="monthly" ?selected=${frequency === 'monthly'}>${t('rewards.money.monthly')}</option>
          </select>
        </div>
        <div class="form-group" id="rw-plan-weekday-group">
          <label class="label" for="rw-plan-weekday">${t('rewards.money.weekday')}</label>
          <select class="input" id="rw-plan-weekday">${weekdayOptions(weekday)}</select>
        </div>
        <div class="form-group" id="rw-plan-monthday-group">
          <label class="label" for="rw-plan-monthday">${t('rewards.money.dayOfMonth')}</label>
          <select class="input" id="rw-plan-monthday">${days}</select>
          <p class="rw-hint">${t('rewards.money.dayOfMonthHint')}</p>
        </div>
        ${foreign(formSwitchRowHtml({ label: t('rewards.money.pausePlan'), checked: Boolean(plan?.paused), attrs: { id: 'rw-plan-paused' } }))}
        <div id="rw-money-error" class="form-error" role="alert" hidden></div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          ${plan ? html`<button type="button" class="btn btn--danger-outline" id="rw-plan-remove">${t('rewards.money.removePlan')}</button>` : nothing}
          <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary" id="rw-money-submit">${t('common.save')}</button>
        </div>
      </form>`),
    onSave: (panel: HTMLElement) => {
      const errEl = panel.querySelector('#rw-money-error') as HTMLElement;
      const submit = panel.querySelector('#rw-money-submit') as HTMLButtonElement;
      const freqEl = panel.querySelector('#rw-plan-frequency') as HTMLSelectElement;
      const syncAnchor = () => {
        const weekly = freqEl.value === 'weekly';
        (panel.querySelector('#rw-plan-weekday-group') as HTMLElement).hidden = !weekly;
        (panel.querySelector('#rw-plan-monthday-group') as HTMLElement).hidden = weekly;
      };
      freqEl.addEventListener('change', syncAnchor);
      syncAnchor();

      // Kein `danger`: der Plan laesst sich neu anlegen, Guthaben und Verlauf
      // bleiben. Rot behauptete eine Endgueltigkeit, die das Beenden nicht hat.
      panel.querySelector('#rw-plan-remove')?.addEventListener('click', async () => {
        const ok = await confirmOverModal(t('rewards.money.confirmRemovePlan', { name: account.display_name }),
          { confirmLabel: t('rewards.money.removePlan'), detail: t('rewards.money.removePlanDetail') });
        if (!ok) return;
        await removeMoneyPlan(account);
      });

      (panel.querySelector('#rw-plan-form') as HTMLFormElement).addEventListener('submit', async (e) => {
        e.preventDefault();
        errEl.hidden = true;
        const amount = readMoneyAmount(panel.querySelector('#rw-money-amount') as HTMLInputElement, errEl, planCtx);
        if (amount == null) return;
        const weekly = freqEl.value === 'weekly';
        const modalContext = captureModalContext();
        submit.disabled = true;
        try {
          await api.put(`/rewards/money/plans/${account.id}`, {
            amount,
            frequency: freqEl.value,
            anchor_day: Number((panel.querySelector(weekly ? '#rw-plan-weekday' : '#rw-plan-monthday') as HTMLSelectElement).value),
            paused: (panel.querySelector('#rw-plan-paused') as HTMLInputElement).checked,
          });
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

/* PLAN BEENDEN. Die Rueckfrage hat das Formular schon geschlossen, wenn dieser
 * Aufruf laeuft: scheitert das Loeschen, gibt es kein Fehlerfeld mehr, in dem
 * es stehen koennte. Ohne `catch` war das eine unbehandelte Rejection - der
 * Plan stand weiter da, und niemand erfuhr, warum (Review zu #1745). Die
 * Meldung kommt als Dialog wie bei den Nachbarn, und die Liste wird in beiden
 * Faellen neu geladen: sie zeigt, was jetzt gilt. */
export async function removeMoneyPlan(account: MoneyAccount) {
  const wish = beginModalOpen();
  try {
    await deleteUnlessGone(`/rewards/money/plans/${account.id}`, 'rewards_money_plan_not_found');
    toast(t('rewards.toastSaved'), 'default');
  } catch (err) {
    // Als Dialog nur im Kontext von vor der Anfrage, sonst als Toast (#2134).
    if (!wish.aborted) await confirmModal(rewardsErrorSentence(err), { confirmLabel: t('rewards.gotIt') });
    else toast(rewardsErrorSentence(err), 'danger');
  }
  await rewardsHooks.refreshActiveTab();
  refocusAfterRender();
}
