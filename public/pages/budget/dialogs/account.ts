/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, captureModalContext, confirmOverModal } from '/components/modal/index.ts';
import { reportFieldErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { openDetailView, closeDetailView, withPrimaryEdit } from '/components/detail-view/index.ts';
import { colorPickerHtml, wireColorPicker } from '/utils/color-picker.ts';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { draw, fieldDefault, foreign } from '/utils/lit-draw.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { amountToInput, parseAmountInput } from '/utils/money.ts';
import { amountFieldError, amountFieldHtml, setAmountUnit } from '/utils/amount-field.ts';
import { appendCurrencyOptions } from '/components/currency-select.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { state, budgetMod, budgetHooks } from '../state.ts';
import { writeTabToUrl } from '../tabs.ts';
import { readOnly } from '../read-only.ts';
import { ACCOUNT_TYPE_ICONS, accountTypeLabel, accountAccent, ACCOUNT_TYPES, ACCOUNT_COLORS } from '../accounts.ts';
import { formatAmount } from '../format.ts';
import { showBudgetError, BUDGET_SAVE_FAILED } from '../refusals.ts';
import { CURRENCY_CODES } from '/shared/currency-codes.ts';
import { reloadMonth, loadAccounts, deleteEmptyAccountWithUndo } from '../data.ts';
import type { BudgetAccount } from '../types.ts';
import { showToast } from '/utils/toast-show.ts';

/**
 * Der Kontoauszug eines Kontos (Drilldown-Filter in der Buchungsliste). Kommt
 * der Weg aus dem Reiter Konten, fuehrt das x am Konto-Chip dorthin zurueck
 * (`accountFilterFrom`, S10-F3) - nicht in die ungefilterte Uebersicht.
 */
async function showAccountStatement(accountId: number, { from = null }: { from?: string | null } = {}) {
  state.accountFilterId = accountId;
  state.accountFilterFrom = from;
  state.activeTab = 'budget';
  // Aktive Pille mitziehen: dieser Wechsel läuft nicht über die Tab-Leiste,
  // daher malt wireTablist ihn nur über sync() nach (updateTabs tut es nicht mehr).
  budgetMod._tablist?.sync('budget');
  writeTabToUrl('budget');
  await reloadMonth();
  budgetHooks.renderBody!();
  // Der Ausloeser ist weg (Blatt geschlossen, Liste neu) - ohne Fokus-Umzug
  // faellt der Fokus auf <body> und Tastatur-/Screenreader-Nutzer landen
  // wieder am Seitenanfang. Das Panel ist tabindex="0" und trägt den Titel.
  budgetMod._container!.querySelector<HTMLElement>('#budget-body')?.focus();
}

/**
 * DAS KONTO LIEST SICH ZUERST (Ulas 28.10., S10-F3; E1). Der Tipp auf ein Konto
 * verliess den Reiter Konten und stand in der Uebersicht mit einem Filter-Chip -
 * der Rueckweg war das x am Chip. Jetzt oeffnet er das Leseblatt des Kontos wie
 * Buchung, Abo und Ausgabe: Typ, Saldo, Startsaldo, bei Kreditkarten Bank und
 * Rahmen. "Buchungen anzeigen" ist die Nebenhandlung (dann der Auszug, dessen
 * x in die Konten zurueckfuehrt), "Bearbeiten" der eine Primaerknopf; bei
 * Nur-lesen steht nur der Weg zu den Buchungen.
 */
function accountReadSections(account: BudgetAccount) {
  const currency = account.currency || state.currency;
  const credit = account.type === 'credit';
  return [
    { icon: ACCOUNT_TYPE_ICONS[account.type as keyof typeof ACCOUNT_TYPE_ICONS] || ACCOUNT_TYPE_ICONS.other, label: t('budget.accountTypeLabel'), value: accountTypeLabel(account.type) },
    { icon: 'banknote', label: t('budget.balance'), value: formatAmount(account.current_balance ?? 0, currency) },
    { icon: 'flag', label: t('budget.startingBalanceLabel'), value: formatAmount(account.starting_balance ?? 0, currency) },
    { icon: 'landmark', label: t('budget.creditBankLabel'), value: credit ? (account.credit_bank || '') : '' },
    { icon: 'credit-card', label: t('budget.creditLimitLabel'), value: credit && account.credit_limit != null ? formatAmount(account.credit_limit, currency) : '' },
  ];
}

export function openAccountReadView(account: BudgetAccount) {
  const leave = (next: () => unknown) => async ({ close }: { close?: (opts?: { force?: boolean }) => Promise<unknown> } = {}) => {
    await (close ?? closeDetailView)({ force: true });
    await next();
  };
  const statement = {
    id: 'budget-account-read-statement',
    label: t('budget.showAccountTransactions'),
    icon: 'list',
    variant: 'secondary',
    onClick: leave(() => showAccountStatement(account.id, { from: 'accounts' })),
  };
  const actions = readOnly() ? [statement] : withPrimaryEdit([statement], {
    id: 'budget-account-read-edit',
    label: t('common.edit'),
    onClick: leave(() => openAccountModal(account)),
  });
  return openDetailView({
    title: account.name,
    key: `budget-account:${account.id}`,
    accentColor: accountAccent(account.color),
    size: 'sm',
    sections: accountReadSections(account),
    actions,
  });
}

export function openAccountModal(account: BudgetAccount | null = null) {
  if (readOnly()) return;
  const isEdit = !!account;
  // No currency of its own ('' in the select) follows the household's, also when that changes.
  const ownCurrency = account?.currency || '';
  // Ein Konto kann eine eigene Währung tragen (budget_accounts.currency). Der
  // Saldo rastert dann nach dieser, nicht nach der des Haushalts: sonst wies ein
  // EUR-Konto im JPY-Haushalt einen gültigen Saldo von 12,75 zurück, und ein
  // JPY-Konto im EUR-Haushalt liesse Bruchteile von Yen zu.
  const accountCurrency = account?.currency || state.currency;
  const typeOpts = ACCOUNT_TYPES.map((key) =>
    html`<option value="${key}" ?selected=${isEdit && account!.type === key}>${accountTypeLabel(key)}</option>`
  );

  const currentColor = isEdit ? (account!.color || '') : '';
  const activeType = isEdit ? account!.type : 'checking';
  // EIN FARBWAEHLER (Critique R24, E6; Uebergabe S3): die Kontofarben sind
  // kuratierte Token-Toene (sie sind zugleich die Serienfarben der Diagramme)
  // und gehen deshalb OHNE "Eigene" durch denselben Baustein wie jede andere
  // Farbreihe der App - vorher eine eigene Swatch-Reihe mit eigener Klasse
  // (`.budget-color-swatch`) und wireTablist. Die Standardfarbe ist der leere
  // Wert und malt den Modulton.
  const colorOptions = [
    { value: '', paint: 'var(--module-accent)', label: t('budget.accountColorDefault') },
    ...ACCOUNT_COLORS.map((c) => ({ value: c.value, label: t(c.nameKey) })),
  ];

  const content = html`
    <div class="form-group">
      <label class="form-label" for="am-name">${t('budget.accountNameLabel')}${foreign(REQUIRED_MARK)}</label>
      <input type="text" class="form-input" id="am-name" maxlength="100"
             placeholder="${t('budget.accountNamePlaceholder')}" ${fieldDefault(isEdit ? account!.name : '')} required>
    </div>
    <div class="form-group">
      <label class="form-label" for="am-type">${t('budget.accountTypeLabel')}</label>
      <select class="form-input" id="am-type">${typeOpts}</select>
    </div>
    <div class="form-group">
      <label class="form-label" for="am-currency">${t('budget.loanCurrencyLabel')}</label>
      <select class="form-input" id="am-currency" aria-describedby="am-currency-hint">
        <option value="">${t('budget.accountCurrencyHousehold', { currency: state.currency })}</option>
      </select>
      <p class="form-hint" id="am-currency-hint">${t('budget.accountCurrencyHint')}</p>
    </div>
    <div class="form-group">
      <label class="form-label" for="am-balance">${t('budget.startingBalanceLabel')}</label>
      ${foreign(amountFieldHtml({ id: 'am-balance', currency: accountCurrency, value: isEdit ? account!.starting_balance : '', required: false }))}
      <p class="form-hint">${t('budget.startingBalanceHint')}</p>
    </div>
    <div id="am-credit-fields" ?hidden=${activeType !== 'credit'}>
      <div class="form-group">
        <label class="form-label" for="am-credit-bank">${t('budget.creditBankLabel')}</label>
        <input type="text" class="form-input" id="am-credit-bank" maxlength="100"
               placeholder="${t('budget.creditBankPlaceholder')}" ${fieldDefault(isEdit ? (account!.credit_bank ?? '') : '')}>
      </div>
      <div class="form-group">
        <label class="form-label" for="am-credit-limit">${t('budget.creditLimitLabel')}</label>
        <!-- Platzhalter aus der Kontowährung: bei JPY ist ein Hundertstel keine
             Einheit, die es gibt. Ein Rahmen ist nie negativ, 0 ist erlaubt, und
             leer heisst "kein Rahmen gepflegt". -->
        ${foreign(amountFieldHtml({ id: 'am-credit-limit', currency: accountCurrency, value: isEdit ? (account!.credit_limit ?? '') : '', required: false }))}
        <p class="form-hint">${t('budget.creditLimitHint')}</p>
      </div>
    </div>
    <div class="form-group">
      <span class="form-label" id="am-color-label">${t('budget.accountColorLabel')}</span>
      ${foreign(colorPickerHtml({ id: 'am-color', value: currentColor, labelledBy: 'am-color-label', options: colorOptions, custom: false }))}
    </div>

    <div class="modal-panel__footer modal-panel__footer--plain">
      <div class="modal-panel__footer-group modal-panel__footer-group--tight">
      ${isEdit ? html`<button type="button" class="btn btn--danger-outline" id="am-delete">
        <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}
      </button>
      <button class="btn btn--secondary btn--icon" id="am-archive"
              aria-label="${account!.archived ? t('budget.unarchiveAccount') : t('budget.archiveAccount')}"
              title="${account!.archived ? t('budget.unarchiveAccount') : t('budget.archiveAccount')}">
        <i data-lucide="${account!.archived ? 'archive-restore' : 'archive'}" class="icon-md" aria-hidden="true"></i>
      </button>` : html`<div></div>`}
      </div>
      <div class="modal-panel__footer-group">
        <button class="btn btn--secondary" id="am-cancel">${t('common.cancel')}</button>
        <button class="btn btn--primary" id="am-save">${isEdit ? t('common.save') : t('common.add')}</button>
      </div>
    </div>`;

  openSharedModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('budget.editAccount') : t('budget.newAccount'),
    initialFocus: isEdit ? 'edit' : 'first-field',
    mount: (el: HTMLElement) => draw(el, content),
    size: 'sm',
    onSave(panel) {
      wireColorPicker(panel);

      const currencySelect = panel.querySelector('#am-currency') as HTMLSelectElement;
      appendCurrencyOptions(currencySelect, ownCurrency);
      // A stored code the list does not carry (older API writes) stays, under its own name.
      if (ownCurrency && !CURRENCY_CODES.includes(ownCurrency)) {
        const option = document.createElement('option');
        option.value = ownCurrency;
        option.textContent = ownCurrency;
        currencySelect.appendChild(option);
      }
      currencySelect.value = ownCurrency;
      const chosenCurrency = () => currencySelect.value || state.currency;
      let shownCurrency = accountCurrency;
      currencySelect.addEventListener('change', () => {
        const next = chosenCurrency();
        for (const [id, stored] of [['am-balance', account?.starting_balance], ['am-credit-limit', account?.credit_limit]] as const) {
          const input = panel.querySelector(`#${id}`) as HTMLInputElement;
          // An untouched stored amount is written for the new currency: "10,00" francs
          // are "10" yen, not a yen amount with two places.
          if (input.value === amountToInput(stored, shownCurrency)) input.value = amountToInput(stored, next);
          setAmountUnit(input, next);
        }
        shownCurrency = next;
      });

      panel.querySelector('#am-cancel').addEventListener('click', closeModal);

      // Bank und Limit gehören nur zur Kreditkarte; bei jedem anderen Typ wären
      // sie ein Feld ohne Bedeutung.
      const creditFields = panel.querySelector('#am-credit-fields');
      panel.querySelector('#am-type').addEventListener('change', (ev: Event & { target: any }) => {
        creditFields.hidden = ev.target.value !== 'credit';
      });

      panel.querySelector('#am-archive')?.addEventListener('click', async () => {
        if (readOnly()) return;
        const nextArchived = !account!.archived;
        const modalContext = captureModalContext();
        try {
          await api.put(`/budget/accounts/${account!.id}`, { archived: nextArchived });
          closeModal({ force: true, context: modalContext });
          await reloadAfterSave(() => loadAccounts());
          budgetHooks.renderBody!();
          refocusAfterRender();
          showToast(nextArchived ? t('budget.accountArchivedToast') : t('budget.accountRestoredToast'), 'success');
        } catch (err) {
          showBudgetError(err);
        }
      });

      panel.querySelector('#am-delete')?.addEventListener('click', async () => {
        if (readOnly()) return;
        // RUECKFRAGE NUR BEI KASKADE (Critique R23, D6): ein Konto MIT Buchungen
        // nimmt ihnen die Kontozuordnung - das benennt der Dialog vorher. Ein
        // leeres Konto geht mit Rueckgaengig: geloescht wird erst, wenn die
        // Frist des Toasts endet.
        // Haengen fremde private Buchungen daran, die hier niemand sieht,
        // laesst der Server das Konto fuer deren Besitzer als Huelle stehen
        // (helpers.js ACCOUNT_SHELL) - fuer diese Seite ist es so oder so weg.
        if (!(Number(account!.entry_count) > 0)) {
          closeModal({ force: true, context: captureModalContext() });
          deleteEmptyAccountWithUndo(account!);
          refocusAfterRender();
          return;
        }
        // confirmOverModal statt confirmModal: „Abbrechen" gibt das Konto-Modal
        // unverändert zurück, statt es samt Eingaben zu verdrängen. Bestätigt
        // der Nutzer, ist es beim Weiterlaufen hier bereits geschlossen.
        const ok = await confirmOverModal(
          t('budget.deleteAccountConfirm', { name: account!.name }),
          { confirmLabel: t('common.delete'), danger: true, detail: t('budget.deleteAccountConfirmDetail') },
        );
        if (!ok) return;
        try {
          await api.delete(`/budget/accounts/${account!.id}`);
          await reloadMonth();
          budgetHooks.renderBody!();
          refocusAfterRender();
          showToast(t('common.deletedNamed', { name: account!.name }), 'success');
        } catch (err) {
          showBudgetError(err);
        }
      });

      panel.querySelector('#am-save').addEventListener('click', async () => {
        if (readOnly()) return;
        const saveBtn = panel.querySelector('#am-save');
        const name    = panel.querySelector('#am-name').value.trim();
        const type    = panel.querySelector('#am-type').value;
        const startingBalance = parseAmountInput(panel.querySelector('#am-balance').value) ?? 0;
        const creditLimit = parseAmountInput(panel.querySelector('#am-credit-limit').value);

        const currency = chosenCurrency();
        // Alle Felder auf einmal, Fokus aufs erste im Bild (Critique R19).
        const balanceEl = panel.querySelector('#am-balance');
        if (reportFieldErrors([
          !name && [panel.querySelector('#am-name'), t('common.titleRequired')],
          amountFieldError(balanceEl, currency, {
            sign: 'any', original: isEdit ? account!.starting_balance : null, originalCurrency: accountCurrency,
          }),
          type === 'credit' && amountFieldError(panel.querySelector('#am-credit-limit'), currency, {
            sign: 'nonNegative', original: isEdit ? (account!.credit_limit ?? null) : null, originalCurrency: accountCurrency,
          }),
        ])) return;

        // Nothing is converted: what the account holds keeps its numbers. Asked for every
        // existing account, as the count of entries leaves out what others hide.
        // The form stays under the question, so a refused save keeps what was typed.
        if (isEdit && currency !== accountCurrency) {
          const ok = await confirmOverModal(
            t('budget.accountCurrencyChangeConfirm', { currency }),
            { confirmLabel: t('common.confirm'), detail: t('budget.accountCurrencyChangeDetail', { currency }), closeOnConfirm: false },
          );
          if (!ok || readOnly()) return;
        }

        const modalContext = captureModalContext();
        saveBtn.disabled = true;
        saveBtn.textContent = '…';
        try {
          const body: { name: string; type: string; starting_balance: number; color: string | null; currency?: string | null; credit_bank?: string | null; credit_limit?: number | null } = { name, type, starting_balance: startingBalance, color: panel.querySelector('#am-color').value || null };
          // Ein Typwechsel weg von der Kreditkarte räumt die Felder mit ab, sonst
          // blieben Bank und Limit unsichtbar am Konto hängen.
          body.credit_bank  = type === 'credit' ? (panel.querySelector('#am-credit-bank').value.trim() || null) : null;
          body.credit_limit = type === 'credit' ? creditLimit : null;
          // Sent only when changed, so a save from an older dialog does not undo a newer one.
          const currencyChanged = currencySelect.value !== ownCurrency;
          if (!isEdit || currencyChanged) body.currency = currencySelect.value || null;
          if (isEdit) {
            await api.put(`/budget/accounts/${account!.id}`, body);
          } else {
            await api.post('/budget/accounts', body);
          }
          closeModal({ force: true, context: modalContext });
          // Another currency changes the month's totals, not only the account.
          await reloadAfterSave(async () => {
            if (!(await loadAccounts()) && isEdit && currencyChanged) await reloadMonth();
          });
          budgetHooks.renderBody!();
          refocusAfterRender();
          showToast(isEdit ? t('budget.accountSavedToast') : t('budget.accountAddedToast'), 'success');
        } catch (err) {
          saveBtn.disabled = false;
          saveBtn.textContent = isEdit ? t('common.save') : t('common.add');
          showBudgetError(err, { panel, fallback: BUDGET_SAVE_FAILED });
        }
      });
    },
  });
}
