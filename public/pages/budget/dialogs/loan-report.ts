/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { openModal as openSharedModal, closeModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { t, getNumberFormat } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { state } from '../state.ts';
import { readOnly } from '../read-only.ts';
import { accountName } from '../accounts.ts';
import { formatLoanAmount, formatAmount, formatBudgetMonth, formatEntryDate, formatMonthLabel } from '../format.ts';
import { loanInterestMeta } from '../views/loan-card.ts';
import { openLoanModal, deleteLoan } from './loan-save.ts';
import type { BudgetLoan } from '../types.ts';

export function openLoanReport(loan: BudgetLoan) {
  const payments = (loan.payments ?? []).slice()
    .sort((a, b) => (new Date(b.paid_date as string) as unknown as number) - (new Date(a.paid_date as string) as unknown as number) || b.installment_number! - a.installment_number!);
  // Verzinste Darlehen trennen Restschuld (offenes Kapital, die Zahl der Bank) und
  // Restzahlungssumme (inklusive der Zinsen, die noch anfallen). Zinsfreie Darlehen
  // kennen den Unterschied nicht und behalten die bisherigen vier Kennzahlen.
  const interest = loan.interest;
  const cells = interest
    ? [
      [t('budget.loanPrincipalAmount'), formatLoanAmount(interest.principal, loan)],
      [t('budget.loanRemainingPrincipal'), formatLoanAmount(loan.remaining_principal, loan)],
      [t('budget.loanStillToPay'), formatLoanAmount(loan.remaining_amount, loan)],
      [t('budget.loanPaidAmount'), formatLoanAmount(loan.paid_amount, loan)],
      /* ZWEI ZAHLEN, NICHT EINE (#964). Links steht, was der Kontostand hergibt -
       * wer sondertilgt, sieht sie sinken. In Klammern die Planzahl, damit der
       * Vertragsblick nicht still verschwindet: die Bank schickt weiter dieselbe
       * Rate, und die uebrigen Kennzahlen daneben (Monatsrate, Gesamtzins)
       * beschreiben ausdruecklich den Vertrag. Wo die Prognose nicht zu rechnen
       * ist - Rate deckt den Zins nicht, Laufzeit ueber der Grenze - bleibt es
       * bei der Planzahl allein. */
      [t('budget.loanRemainingInstallments'),
        (loan.remaining_installments_forecast != null
          && loan.remaining_installments_forecast !== loan.remaining_installments)
          ? t('budget.loanRemainingInstallmentsForecast', {
            forecast: loan.remaining_installments_forecast,
            plan: loan.remaining_installments,
          })
          : String(loan.remaining_installments)],
    ]
    : [
      [t('budget.loanAmountLabel'), formatLoanAmount(loan.total_amount, loan)],
      [t('budget.loanRemainingAmount'), formatLoanAmount(loan.remaining_amount, loan)],
      [t('budget.loanPaidAmount'), formatLoanAmount(loan.paid_amount, loan)],
      [t('budget.loanRemainingInstallments'), String(loan.remaining_installments)],
    ];
  const content = html`
    <div class="loan-report">
      <div class="loan-report__hero">
        <div>
          <div class="loan-report__borrower">${loan.borrower}</div>
          <div class="loan-report__title">${loan.title}</div>
        </div>
        <span class="loan-report__status loan-report__status--${loan.status}">
          ${loan.status === 'paid' ? t('budget.loanStatusPaid') : t('budget.loanStatusActive')}
        </span>
      </div>
      <div class="loan-report__grid">
        ${cells.map(([label, value]) => html`<div><span>${label}</span><strong>${value}</strong></div>`)}
      </div>
      ${loanReportDetails(loan)}
      ${loan.is_foreign_currency ? html`<p class="form-hint budget-loan-hint">${t('budget.loanRateInfo', {
        currency: loan.currency,
        rate: getNumberFormat({ maximumFractionDigits: 6 }).format(Number(loan.exchange_rate || 1)),
        base: state.currency,
        amount: formatAmount(Number(interest ? loan.remaining_principal : loan.remaining_amount) * Number(loan.exchange_rate || 1)),
      })}</p>` : nothing}
      <div class="loan-report__section-title">${t('budget.loanTransactions')}</div>
      ${payments.length ? html`
        <div class="loan-report__transactions">
          ${payments.map((payment) => html`
            <div class="budget-loan-transaction">
              <div>
                <strong>${t('budget.loanInstallmentNumber', { number: payment.installment_number, total: loan.installment_count })}</strong>
                <span>${formatEntryDate(payment.paid_date)}</span>
              </div>
              <div>
                <strong>${formatLoanAmount(payment.amount, loan)}</strong>
              </div>
            </div>
          `)}
        </div>
      ` : html`<div class="budget-loans__empty">${t('budget.loanNoTransactions')}</div>`}
    </div>
    ${readOnly() ? html`<div class="modal-panel__footer modal-panel__footer--plain">
      <div></div>
      <button class="btn btn--primary" id="loan-report-close">${t('common.close')}</button>
    </div>` : html`<div class="modal-panel__footer">
      <button type="button" class="btn btn--danger-outline" id="loan-report-delete"
              aria-label="${t('common.deleteNamed', { name: loan.title })}">
        <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}
      </button>
      <button type="button" class="btn btn--secondary" id="loan-report-close">${t('common.close')}</button>
      <button type="button" class="btn btn--primary" id="loan-report-edit">${t('common.edit')}</button>
    </div>`}`;

  openSharedModal({
    title: t('budget.loanReportTitle'),
    mount: (el: HTMLElement) => draw(el, content),
    size: 'md',
    onSave(panel) {
      panel.querySelector('#loan-report-close')?.addEventListener('click', closeModal);
      // EINE ZEILENBEDIENUNG (R14 P8): Bearbeiten und Loeschen wohnen hier,
      // nicht mehr an der Karte. Bearbeiten ersetzt das Blatt; Loeschen fragt
      // wie bisher (deleteLoan) und schliesst den Bericht vorher.
      panel.querySelector('#loan-report-edit')?.addEventListener('click', () => {
        closeModal({ force: true });
        openLoanModal(loan as any);
      });
      panel.querySelector('#loan-report-delete')?.addEventListener('click', async () => {
        closeModal({ force: true });
        await deleteLoan(loan.id);
        refocusAfterRender();
      });
    },
  });
}

/** With a due day the first month is the contract's calendar month, without one a budget month (#2063). */
const startMonthLabel = (loan: BudgetLoan) => (loan.due_day == null ? formatBudgetMonth : formatMonthLabel)(loan.start_month as string);

/**
 * Die Angaben des Darlehens-Dialogs, die weder die Karte noch der Bericht
 * sonst trug (#1265 P7): Konto, erster Faelligkeitsmonat, Faelligkeitstag
 * (#1631), Zinsmodell samt Anfangstilgung und Notizen. Der Bericht IST die Leseansicht eines Darlehens -
 * die Karte oeffnet ihn fuer jeden, und bei `budget: read` ist er der einzige
 * Weg zu diesen Werten. Leere Angaben fallen weg: die Antwort folgt dem
 * Datensatz. Jeder Wert wird in der Vorlage gebunden - Konto und Notiz sind Eingaben.
 */
export function loanReportDetails(loan: BudgetLoan): Markup {
  const it = loan.interest;
  const rows = [
    [t('budget.loanAccountLabel'), accountName(loan.account_id), false],
    [t('budget.loanDetailStartMonthLabel'), loan.start_month ? startMonthLabel(loan) : '', false],
    [t('budget.loanDueDayLabel'), loan.due_day != null ? getNumberFormat().format(Number(loan.due_day)) : '', false],
    [t('budget.loanInitialRepaymentLabel'), it?.initial_repayment_rate != null
      ? getNumberFormat({ maximumFractionDigits: 2 }).format(Number(it.initial_repayment_rate)) : '', false],
    [t('budget.loanInterestModeLabel'), it ? loanInterestMeta(it, loan) : '', true],
    [t('budget.loanNotesLabel'), loan.notes || '', true],
  ].filter(([, value]) => value);
  if (!rows.length) return nothing;
  return html`<div class="loan-report__grid loan-report__grid--details">
        ${rows.map(([label, value, wide]) => wide
          ? html`<div class="loan-report__cell--wide"><span>${label}</span><strong>${value}</strong></div>`
          : html`<div><span>${label}</span><strong>${value}</strong></div>`)}
      </div>`;
}
