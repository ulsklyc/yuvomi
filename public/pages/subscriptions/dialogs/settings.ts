/**
 * The settings dialog: monthly budget and base currency.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { api } from '/api.js';
import { closeModal, openModal, captureModalContext } from '/components/modal/index.ts';
import { reportFieldError, reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { html } from 'lit-html';
import { directive } from 'lit-html/directive.js';
import { t } from '/i18n.js';
import { amountPlaceholder, amountToInput, parseAmountInput } from '/utils/money.ts';
import { setAmountCurrency, amountFieldError } from '/utils/amount-field.ts';
import { ElementAttributes } from '/utils/lit-draw.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { pageOwner, state } from '../state.ts';
import { dialogBody, readOnly } from '../common.ts';
import { reload } from '../data.ts';
import { reportError } from '../errors.ts';
import { comboboxMarkup, currencyItems, wireCombobox } from './fields.ts';

class AmountInput extends ElementAttributes {
  protected attributes([currency, value]: [string | null | undefined, unknown?]) {
    return {
      type: 'text', inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false',
      placeholder: amountPlaceholder(currency), value: amountToInput(value ?? '', currency),
    };
  }
}

/**
 * The attributes of an amount field (`amountInputAttrs()` of utils/amount-field.ts, a run of
 * attributes as a string) on a template's `<input>`: the same six, in the same order.
 */
export const amountInput = directive(AmountInput);

export async function openSettingsModal() {
  if (readOnly()) return;
  const content = html`
    <form id="subscriptions-settings-form" novalidate>
      <div class="form-group">
        <label class="form-label" for="subscriptions-budget">${t('subscriptions.monthlyBudgetLabel')}</label>
        <input class="form-input" id="subscriptions-budget" ${amountInput(state.settings.base_currency, state.settings.monthly_budget)}>
      </div>
      ${comboboxMarkup({
        id: 'subscriptions-base-currency',
        label: t('subscriptions.baseCurrencyLabel'),
        items: currencyItems(),
        value: state.settings.base_currency,
        placeholder: t('subscriptions.currencySearchPlaceholder'),
      })}
      <div class="form-group">
        <small>${t('subscriptions.fixerHint')}</small>
      </div>
      <div class="modal-panel__footer subscriptions-modal-footer">
        <button class="btn btn--secondary" type="button" id="subscriptions-settings-cancel">${t('common.cancel')}</button>
        <button class="btn btn--primary" type="submit">${t('common.save')}</button>
      </div>
    </form>
  `;
  openModal({
    title: t('subscriptions.settingsTitle'),
    mount: dialogBody(content),
    size: 'sm',
    onSave(panel: HTMLElement) {
      wireCombobox(panel, 'subscriptions-base-currency');
      panel.querySelector<HTMLInputElement>('#subscriptions-base-currency')!.addEventListener('change', (event: Event) => {
        setAmountCurrency(panel.querySelector<HTMLInputElement>('#subscriptions-budget'), (event.target as HTMLInputElement).value);
      });
      panel.querySelector<HTMLButtonElement>('#subscriptions-settings-cancel')!.addEventListener('click', closeModal as () => void);
      panel.querySelector<HTMLFormElement>('#subscriptions-settings-form')!.addEventListener('submit', async (event: Event) => {
        event.preventDefault();
        if (readOnly()) return;
        // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des Markups melden sich am Feld (constraintErrors, components/form-feedback.ts).
        if (reportFieldErrors(constraintErrors(event.currentTarget as HTMLFormElement))) return;
        const baseCurrency = panel.querySelector<HTMLInputElement>('#subscriptions-base-currency')!.value;
        if (!baseCurrency) {
          reportFieldError(panel.querySelector('#subscriptions-base-currency-search'), t('subscriptions.currencyRequired'));
          return;
        }
        // Der Betrag als TEXT (D1); ein Bestandsbudget neben dem Raster bleibt
        // unangetastet speicherbar. Leer heisst kein Budget (0).
        const budgetProblem = amountFieldError(panel.querySelector<HTMLInputElement>('#subscriptions-budget'), baseCurrency, {
          sign: 'nonNegative',
          original: state.settings.monthly_budget ?? null,
          originalCurrency: state.settings.base_currency ?? null,
        });
        if (budgetProblem) {
          reportFieldError(...budgetProblem);
          return;
        }
        const owner = pageOwner();
        const dialog = captureModalContext();
        try {
          await api.put('/budget/subscriptions/settings', {
            monthly_budget: parseAmountInput(panel.querySelector<HTMLInputElement>('#subscriptions-budget')!.value) ?? 0,
            base_currency: baseCurrency,
          });
          await closeModal({ force: true, context: dialog });
          if (await reloadAfterSave(() => reload({ refreshRates: true }, { owner }))) refocusAfterRender();
          showToast(t('subscriptions.settingsSaved'), 'success');
        } catch (err) {
          reportError(err, { owner });
        }
      });
    },
  });
}
