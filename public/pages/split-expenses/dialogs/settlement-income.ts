/**
 * Optional confirmed dialog to add a recorded settlement to the Budget as income (#2593).
 * Never called automatically without confirmation: Split and Budget stay two ledgers.
 */

import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, captureModalContext, beginModalOpen } from '/components/modal/index.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { t } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { html, nothing } from 'lit-html';
import { fieldDefault, foreign } from '/utils/lit-draw.ts';
import { amountPlaceholder, amountToInput } from '/utils/money.ts';
import { budgetCategoryLabel } from '/utils/category-labels.ts';
import { showToast } from '/utils/toast-show.ts';
import { splitHooks } from '../state.ts';
import { dialogBody, isSplitGuest, loadedGroupId, paymentParams, readOnly } from '../common.ts';
import { loadGroupData, refreshDashboard } from '../data.ts';
import { decimalString, rejectSplitAmount } from './split-form.ts';
import type { Settlement } from '../types.ts';

interface IncomeDefaults {
  owner_id: number;
  account_id: number | null;
  account_source: 'last_income' | 'default_account' | 'none';
  category: string;
  date: string;
  currency: string;
  owners: Array<{ id: number; display_name: string }>;
  accounts: Array<{ id: number; name: string; currency: string | null }>;
  categories: Array<{ key: string; name: string }>;
}

/**
 * `justSaved`: the step follows a payment that is already stored. When it cannot
 * load, the user hears that the payment is saved; the global handler's error
 * would read as a failed payment and invite a second booking.
 * `groupId`: the group of the payment; by then another one may be open.
 */
export async function openSettlementIncomeModal(settlement: Settlement, { justSaved = false, groupId = loadedGroupId() }: { justSaved?: boolean; groupId?: number | null } = {}) {
  if (readOnly() || isSplitGuest() || !groupId || !settlement?.id) return;
  const signal = beginModalOpen();
  const payeeQuery = settlement.payee_id != null ? `?payee_id=${encodeURIComponent(String(settlement.payee_id))}` : '';
  let defaultsRes;
  try {
    defaultsRes = await api.get(`/split-expenses/groups/${groupId}/settlement-income-defaults${payeeQuery}`);
  } catch (err) {
    // An ended session has its own way (auth:expired).
    if (!justSaved || (err as { status?: number } | null)?.status === 401) throw err;
    showToast(t('splitExpenses.settlementIncomeLoadFailed', {
      action: t('splitExpenses.addSettlementIncome'),
      section: t('splitExpenses.activity'),
    }), 'warning', 8000);
    return;
  }
  if (signal.aborted) return;
  const defaults: IncomeDefaults | undefined = defaultsRes?.data;
  if (!defaults) return;
  // Paid to someone without a budget here (a guest): the only owner left would be
  // the caller, so do not suggest it unasked. The activity still offers the step.
  if (justSaved && !defaults.owners.some((owner) => owner.id === settlement.payee_id)) return;

  const defaultTitle = t('splitExpenses.settlementIncomeDefaultTitle', { payer: settlement.payer_name || '' }).trim();
  const initialAmount = amountToInput(settlement.amount, settlement.currency);
  const bookingCurrency = (accountId: string) =>
    defaults.accounts.find((a) => String(a.id) === accountId)?.currency || defaults.currency;
  const currencyMismatch = (accountId: string) => bookingCurrency(accountId) !== settlement.currency;

  openSharedModal({
    title: t('splitExpenses.addSettlementIncomeTitle'),
    mount: dialogBody(html`
      <form id="split-settlement-income-form" class="split-form" novalidate>
        <p class="form-hint">${t('splitExpenses.addSettlementIncomeHint', paymentParams(settlement))}</p>
        <div class="split-form-row">
          <label class="form-field"><span class="form-label">${t('splitExpenses.amount')}${foreign(REQUIRED_MARK)}</span><input class="form-input budget-amount-input" name="amount" inputmode="decimal" placeholder="${amountPlaceholder(settlement.currency)}" required ${fieldDefault(initialAmount)}></label>
          <label class="form-field"><span class="form-label">${t('splitExpenses.date')}</span><yuvomi-datepicker name="date" type="date" value="${defaults.date}"></yuvomi-datepicker></label>
        </div>
        <div class="split-form-row">
          <label class="form-field"><span class="form-label">${t('splitExpenses.incomeOwner')}</span><select class="form-input" name="owner_id">${defaults.owners.map((owner) => html`<option value="${owner.id}" ?selected=${owner.id === defaults.owner_id}>${owner.display_name}</option>`)}</select></label>
          <label class="form-field"><span class="form-label">${t('splitExpenses.incomeAccount')}</span><select class="form-input" name="account_id"><option value="" ?selected=${defaults.account_id == null}>${t('splitExpenses.noAccount')}</option>${defaults.accounts.map((acc) => html`<option value="${acc.id}" ?selected=${acc.id === defaults.account_id}>${acc.currency ? `${acc.name} (${acc.currency})` : acc.name}</option>`)}</select></label>
        </div>
        <p class="form-hint field-hint--warn" id="split-income-currency-warn" role="status" ?hidden=${!currencyMismatch(String(defaults.account_id ?? ''))}>
          <i data-lucide="alert-triangle" aria-hidden="true"></i>
          <span>${t('splitExpenses.incomeCurrencyMismatch', { currency: settlement.currency })}</span>
        </p>
        <div class="split-form-row">
          <label class="form-field"><span class="form-label">${t('splitExpenses.titleLabel')}</span><input class="form-input" name="title" maxlength="200" ${fieldDefault(defaultTitle)}></label>
          <label class="form-field"><span class="form-label">${t('splitExpenses.categoryLabel')}</span><select class="form-input" name="category">${defaults.categories.map((cat) => html`<option value="${cat.key}" ?selected=${cat.key === defaults.category}>${budgetCategoryLabel(cat.key, cat.name, t)}</option>`)}</select></label>
        </div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--secondary" type="button" id="split-skip-settlement-income">${t('common.cancel')}</button>
          <button class="btn btn--primary" type="submit" id="split-confirm-settlement-income">${t('splitExpenses.addSettlementIncome')}</button>
        </div>
      </form>
    `),
    onSave(panel: HTMLElement) {
      const form = panel.querySelector<HTMLFormElement>('#split-settlement-income-form')!;
      const accountSel = form.querySelector<HTMLSelectElement>('[name="account_id"]')!;
      const currencyWarn = panel.querySelector<HTMLElement>('#split-income-currency-warn')!;
      accountSel?.addEventListener('change', () => {
        currencyWarn.hidden = !currencyMismatch(accountSel.value);
      });
      panel.querySelector('#split-skip-settlement-income')?.addEventListener('click', () => closeModal());
      form?.addEventListener('submit', async (e: SubmitEvent) => {
        e.preventDefault();
        if (readOnly() || isSplitGuest()) return;
        if (reportFieldErrors(constraintErrors(form))) return;
        const amountInput = form.querySelector<HTMLInputElement>('[name="amount"]')!;
        if (rejectSplitAmount(amountInput, bookingCurrency(accountSel.value), { required: true })) return;
        const raw = Object.fromEntries(new FormData(form)) as Record<string, string>;
        const payload = {
          title: raw.title?.trim() || defaultTitle,
          amount: decimalString(raw.amount || ''),
          owner_id: Number(raw.owner_id),
          account_id: raw.account_id ? Number(raw.account_id) : null,
          category: raw.category || defaults.category,
          date: raw.date || defaults.date,
        };
        const dialog = captureModalContext();
        await api.post(`/split-expenses/groups/${groupId}/settlements/${settlement.id}/budget-income`, payload);
        const ownDialog = dialog.isOpen();
        closeModal({ force: true, context: dialog });
        await refreshDashboard();
        await loadGroupData();
        splitHooks.renderAll!();
        if (ownDialog) refocusAfterRender();
      });
    },
  });
}

export function renderLinkedIncomeBadge(settlement: Settlement): ReturnType<typeof html> | typeof nothing {
  // Recorded, but not for this viewer to read: the badge says that much, no details.
  if (!settlement.budget_income && !settlement.budget_income_recorded) return nothing;
  const key = settlement.budget_income?.edited
    ? 'splitExpenses.settlementIncomeLinkedEdited'
    : 'splitExpenses.settlementIncomeLinked';
  return html`<span class="split-activity-income">${t(key)}</span>`;
}
