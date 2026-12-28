/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { reportFieldError } from '/components/form-feedback.ts';
import { vibrate } from '/utils/tactile.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import { dateText } from '/utils/date-format.ts';
import { todayKey } from '/shared/date.ts';
import { parseAmountInput } from '/utils/money.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { state, budgetHooks } from '../state.ts';
import type { BudgetLoan } from '../types.ts';
import { readOnly } from '../read-only.ts';
import { rejectAmount, showLoanSaveError, showBudgetError } from '../refusals.ts';
import { reloadMonth } from '../data.ts';
import { loanPaymentDate } from '../views/loan-card.ts';
import { defaultLoanStart, loanFormFields, wireLoanFormFields } from './loan-form.ts';
import { showToast } from '/utils/toast-show.ts';

/**
 * Prueft "Bereits gezahlte Raten" am Feld, bevor etwas gesendet wird (#1656).
 * `null` = das Feld gibt es nicht (Bearbeiten) oder es ist leer - der Server
 * behandelt beides als "nichts nachtragen".
 *
 * @returns {{ value: number|null }|{ invalid: true }}
 */
function readPaidInstallments(panel: HTMLElement): { value: number | null; invalid?: undefined } | { invalid: true; value?: undefined } {
  const field = panel.querySelector<HTMLInputElement>('#lm-paid');
  // Ein type=number-Feld liefert '' auch fuer Unlesbares ("abc", "1e"); das
  // sagt validity.badInput - ein leeres Feld ist dagegen gueltig.
  if (!field || (field.value.trim() === '' && !field.validity?.badInput)) return { value: null };
  const value = Number(field.value);
  if (field.value.trim() === '' || !Number.isInteger(value) || value < 0) {
    reportFieldError(field, t('budget.loanPaidInstallmentsInvalid'));
    return { invalid: true };
  }
  return { value };
}

/**
 * Prueft den Faelligkeitstag am Feld, bevor etwas gesendet wird (#1631).
 * Leer ist gueltig und heisst "kein Tag" - als `null`, damit ein Bearbeiten den
 * Tag auch wieder wegnehmen kann.
 *
 * @returns {{ value: number|null }|{ invalid: true }}
 */
function readDueDay(panel: HTMLElement): { value: number | null; invalid?: undefined } | { invalid: true; value?: undefined } {
  const field = panel.querySelector<HTMLInputElement>('#lm-due-day');
  // Wie bei den gezahlten Raten: ein type=number-Feld liefert '' auch fuer
  // Unlesbares, das sagt validity.badInput.
  if (!field || (field.value.trim() === '' && !field.validity?.badInput)) return { value: null };
  const value = Number(field.value);
  if (field.value.trim() === '' || !Number.isInteger(value) || value < 1 || value > 31) {
    reportFieldError(field, t('budget.loanDueDayInvalid'));
    return { invalid: true };
  }
  return { value };
}

/**
 * Mit Zins leitet der Server die Laufzeit ab. Die Vorschau liefert genau diese
 * Zahl - hier wird sie fuer den Koerper gefragt, der gleich gespeichert wird,
 * statt eine zweite Zinsformel im Client zu fuehren oder sich auf eine Vorschau
 * zu verlassen, die noch unterwegs sein kann. Kennt die Vorschau keine Laufzeit
 * (Angaben tilgen nicht, Netz weg), entscheidet der Server - seine Absage
 * landet ueber LOAN_REFUSALS am selben Feld.
 *
 * @returns {Promise<number|null>}
 */
async function loanTermFromPreview(body: Record<string, any>): Promise<number | null> {
  try {
    const { data } = await api.post('/budget/loans/preview', body);
    return data?.ok && Number.isInteger(data.total_months) ? data.total_months : null;
  } catch {
    return null;
  }
}

export async function saveLoanFromPanel(panel: HTMLElement, saveBtn: HTMLButtonElement, { loan = null, closeAfterSave = false }: { loan?: BudgetLoan | null; closeAfterSave?: boolean } = {}) {
  if (readOnly()) return;
  const isEdit = Boolean(loan);
  const borrower = panel.querySelector<HTMLInputElement>('#lm-borrower')!.value.trim();
  const title = panel.querySelector<HTMLInputElement>('#lm-title')!.value.trim() || borrower;
  const start_month = panel.querySelector<HTMLInputElement>('#lm-start')!.value;
  const notes = panel.querySelector<HTMLInputElement>('#lm-notes')!.value.trim();
  const mode = panel.querySelector<HTMLSelectElement>('#lm-interest-mode')?.value ?? 'none';

  if (!borrower) {
    reportFieldError(panel.querySelector('#lm-borrower'), t('budget.loanBorrowerRequired'));
    return;
  }
  if (!/^\d{4}-\d{2}$/.test(start_month)) {
    reportFieldError(panel.querySelector('#lm-start'), t('budget.loanStartMonthRequired'));
    return;
  }

  // Währung je Darlehen (#582): Der Kurs zählt nur bei einer abweichenden Währung;
  // sonst schickt der Client gar keinen, damit der Server ihn auf 1 normalisiert.
  const currency = panel.querySelector<HTMLSelectElement>('#lm-currency')?.value || state.currency;
  let exchange_rate = 1;
  if (currency !== state.currency) {
    exchange_rate = parseFloat(panel.querySelector<HTMLInputElement>('#lm-exchange-rate')!.value);
    if (!Number.isFinite(exchange_rate) || exchange_rate <= 0) {
      reportFieldError(panel.querySelector('#lm-exchange-rate'), t('budget.loanExchangeRateRequired'));
      return;
    }
  }

  let body: Record<string, any>;
  if (mode === 'none') {
    const total_amount = parseAmountInput(panel.querySelector<HTMLInputElement>('#lm-amount')!.value);
    const installment_count = parseInt(panel.querySelector<HTMLInputElement>('#lm-installments')!.value, 10);
    // Gegen die Darlehenswährung, nicht gegen die des Budgets: ein Darlehen in
    // JPY rastert in ganzen Yen, auch wenn der Haushalt in EUR rechnet.
    if (rejectAmount(panel.querySelector<HTMLInputElement>('#lm-amount'), currency, {
      original: loan?.total_amount ?? null,
      originalCurrency: loan?.currency || (loan ? state.currency : null),
    })) return;
    if (!Number.isInteger(installment_count) || installment_count < 1) {
      reportFieldError(panel.querySelector('#lm-installments'), t('budget.loanInstallmentsRequired'));
      return;
    }
    const paid = readPaidInstallments(panel);
    if (paid.invalid) return;
    if (paid.value !== null && paid.value > installment_count) {
      reportFieldError(panel.querySelector('#lm-paid'), t('budget.loanPaidInstallmentsMax', { max: installment_count }));
      return;
    }
    body = { borrower, title, start_month, notes, interest_mode: 'none', total_amount, installment_count };
    if (paid.value !== null) body.paid_installments = paid.value;
  } else {
    const principal = parseAmountInput(panel.querySelector<HTMLInputElement>('#lm-principal')!.value);
    const fixed_rate = parseFloat(panel.querySelector<HTMLInputElement>('#lm-fixed-rate')!.value);
    const initial_repayment_rate = parseFloat(panel.querySelector<HTMLInputElement>('#lm-initial-repayment')!.value);
    if (!String(panel.querySelector<HTMLInputElement>('#lm-principal')!.value ?? '').trim()) {
      reportFieldError(panel.querySelector('#lm-principal'), t('budget.loanPrincipalRequired'));
      return;
    }
    if (rejectAmount(panel.querySelector<HTMLInputElement>('#lm-principal'), currency, {
      original: loan?.interest?.principal ?? null,
      originalCurrency: loan?.currency || (loan ? state.currency : null),
    })) return;
    if (isNaN(fixed_rate) || fixed_rate < 0 || fixed_rate > 100) {
      reportFieldError(panel.querySelector('#lm-fixed-rate'), t('budget.loanRateRequired'));
      return;
    }
    if (isNaN(initial_repayment_rate) || initial_repayment_rate <= 0 || initial_repayment_rate > 100) {
      reportFieldError(panel.querySelector('#lm-initial-repayment'), t('budget.loanRepaymentRequired'));
      return;
    }
    body = { borrower, title, start_month, notes, interest_mode: mode, principal, fixed_rate, initial_repayment_rate };
    if (mode === 'fixed_then_variable') {
      const fixed_period_months = parseInt(panel.querySelector<HTMLInputElement>('#lm-fixed-period')!.value, 10);
      const followup_rate = parseFloat(panel.querySelector<HTMLInputElement>('#lm-followup-rate')!.value);
      if (!Number.isInteger(fixed_period_months) || fixed_period_months < 1 || fixed_period_months > 600) {
        reportFieldError(panel.querySelector('#lm-fixed-period'), t('budget.loanFixedPeriodRequired'));
        return;
      }
      if (isNaN(followup_rate) || followup_rate < 0 || followup_rate > 100) {
        reportFieldError(panel.querySelector('#lm-followup-rate'), t('budget.loanRateRequired'));
        return;
      }
      body.fixed_period_months = fixed_period_months;
      body.followup_rate = followup_rate;
    }
    const paid = readPaidInstallments(panel);
    if (paid.invalid) return;
    if (paid.value !== null) body.paid_installments = paid.value;
  }
  const dueDay = readDueDay(panel);
  if (dueDay.invalid) return;
  body.due_day = dueDay.value;
  body.currency = currency;
  body.exchange_rate = exchange_rate;
  // Richtung (#638) und Konto: der Server leitet daraus Vorzeichen, Kategorie und
  // Kontobelastung der Raten ab. Fehlt der Konto-Block (kein Konto angelegt), wird
  // account_id gar nicht mitgeschickt, damit ein PUT die Zuordnung nicht löscht.
  body.direction = panel.querySelector<HTMLSelectElement>('#lm-direction')?.value === 'borrowed' ? 'borrowed' : 'lent';
  const accountSel = panel.querySelector<HTMLSelectElement>('#lm-account');
  if (accountSel) body.account_id = accountSel.value === '' ? null : parseInt(accountSel.value, 10);

  const saveLabel = isEdit ? t('common.save') : t('common.add');
  // Vor der ersten Anfrage: geschlossen wird nur dieser Dialog (#1997).
  const modalContext = captureModalContext();
  saveBtn.disabled = true;
  saveBtn.textContent = '…';
  // Gezahlte Raten gegen die abgeleitete Laufzeit (#1656) - nur wo es etwas zu
  // pruefen gibt, und erst bei gesperrtem Knopf: die Frage geht an den Server.
  if (mode !== 'none' && body.paid_installments > 0) {
    const term = await loanTermFromPreview(body);
    if (term !== null && body.paid_installments > term) {
      saveBtn.disabled = false;
      saveBtn.textContent = saveLabel;
      reportFieldError(panel.querySelector('#lm-paid'), t('budget.loanPaidInstallmentsMax', { max: term }));
      return;
    }
  }
  try {
    if (isEdit) {
      await api.put(`/budget/loans/${loan!.id}`, body);
    } else {
      await api.post('/budget/loans', body);
    }
    await reloadAfterSave(() => reloadMonth());
    if (closeAfterSave) closeModal({ force: true, context: modalContext });
    budgetHooks.renderBody!();
    showToast(isEdit ? t('budget.loanSavedToast') : t('budget.loanAddedToast'), 'success');
  } catch (err) {
    saveBtn.disabled = false;
    saveBtn.textContent = saveLabel;
    showLoanSaveError(panel, err);
  }
}

export function openLoanModal(loan: BudgetLoan | null = null) {
  if (readOnly()) return;
  const isEdit = Boolean(loan);
  const today = todayKey();
  const content = html`
    ${loanFormFields(loan, { startMonth: defaultLoanStart(today) })}
    <div class="modal-panel__footer modal-panel__footer--plain">
      <div></div>
      <div class="modal-panel__footer-group">
        <button class="btn btn--secondary" id="lm-cancel">${t('common.cancel')}</button>
        <button class="btn btn--primary" id="lm-save">${isEdit ? t('common.save') : t('common.add')}</button>
      </div>
    </div>`;

  openSharedModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('budget.editLoan') : t('budget.newLoan'),
    initialFocus: isEdit ? 'edit' : 'first-field',
    mount: (el: HTMLElement) => draw(el, content),
    // 520 statt 400 (R17, E6): achtzehn Felder, darunter Zweierreihen - im
    // 400er-Blatt (innen 366) fielen die Paare einspaltig und der Dialog
    // wurde ein Formularstapel.
    size: 'md',
    onSave(panel) {
      wireLoanFormFields(panel, { newOn: isEdit ? null : today });
      panel.querySelector('#lm-cancel').addEventListener('click', closeModal);
      panel.querySelector('#lm-save').addEventListener('click', async () => {
        const saveBtn = panel.querySelector('#lm-save');
        await saveLoanFromPanel(panel, saveBtn, { loan, closeAfterSave: true });
      });
    },
  });
}

export async function markLoanPayment(id: number) {
  if (readOnly()) return;
  const loan = state.loans.loans.find((item) => item.id === id);
  if (!loan?.next_installment_number) return;
  const paidDate = loanPaymentDate(loan);
  // Die Bestaetigung nennt das Datum (#1631): gebucht wird ohne Dialog, und mit
  // Faelligkeitstag ist es nicht der Tag, an dem getippt wurde.
  const booked = t('budget.loanPaymentAddedOnToast', { date: dateText(paidDate) });
  try {
    const res = await api.post(`/budget/loans/${id}/payments`, {
      installment_number: loan.next_installment_number,
      amount: loan.next_installment_number === loan.installment_count
        ? loan.remaining_amount
        : Math.min(loan.installment_amount!, loan.remaining_amount),
      paid_date: paidDate,
    });
    const paymentId = res.data?.payment?.id;
    await reloadAfterSave(() => reloadMonth());
    budgetHooks.renderBody!();
    vibrate(30);

    // Undo wie bei Löschungen: die eine Geld-Aktion, die eine Verpflichtung
    // *erzeugt*, bekommt dasselbe 5-Sekunden-Netz — Rücknahme löscht die Rate.
    if (paymentId) {
      showToast(booked, 'default', 5000, async () => {
        try {
          await api.delete(`/budget/loans/${id}/payments/${paymentId}`);
          await reloadMonth();
          budgetHooks.renderBody!();
        } catch (err) {
          showBudgetError(err);
        }
      });
    } else {
      showToast(booked, 'success');
    }
  } catch (err) {
    showBudgetError(err);
  }
}

export async function deleteLoan(id: number) {
  if (readOnly()) return;
  const loan = state.loans.loans.find((item) => item.id === id);
  if (!loan) return;

  state.loans.loans = state.loans.loans.filter((item) => item.id !== id);
  budgetHooks.renderBody!();

  scheduleUndoableDelete({
    message: t('budget.loanDeletedToast'),
    commit: async ({ keepalive }) => {
      await api.delete(`/budget/loans/${id}`, { keepalive });
      if (keepalive) return; // Seite verschwindet — kein UI-Refresh mehr
      await reloadMonth();
      budgetHooks.renderBody!();
    },
    restore: (err) => {
      state.loans.loans = [...state.loans.loans, loan];
      budgetHooks.renderBody!();
      if (err) showBudgetError(err);
    },
  });
}

export async function deleteLoanPayment(loanId: number, paymentId: number) {
  if (readOnly()) return;
  const loan = state.loans.loans.find((item) => item.id === loanId);
  const payment = loan?.payments?.find((item) => item.id === paymentId);

  if (loan && payment) {
    loan.payments = loan.payments!.filter((item) => item.id !== paymentId);
    budgetHooks.renderBody!();
  }

  scheduleUndoableDelete({
    message: t('budget.deletedToast'),
    commit: async ({ keepalive }) => {
      await api.delete(`/budget/loans/${loanId}/payments/${paymentId}`, { keepalive });
      if (keepalive) return; // Seite verschwindet — kein UI-Refresh mehr
      await reloadMonth();
      budgetHooks.renderBody!();
    },
    restore: (err) => {
      if (loan && payment) {
        loan.payments = [...(loan.payments || []), payment];
        budgetHooks.renderBody!();
      }
      if (err) showBudgetError(err);
    },
  });
}
