/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t, getNumberFormat } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { todayKey } from '/shared/date.ts';
import { foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { state } from '../state.ts';
import { readOnly } from '../read-only.ts';
import { formatLoanAmount, formatBudgetMonth, isBorrowedLoan, loanBudgetEquivalent } from '../format.ts';
import type { BudgetLoan } from '../types.ts';

interface LoanInterest {
  mode: string;
  monthly_payment: number;
  remaining_after_binding: number;
  fixed_rate: number;
  followup_rate: number;
  binding_end_month?: string | null;
  principal: number;
  initial_repayment_rate?: number | null;
}

// Rate in Landes-Locale mit Prozentzeichen (z. B. „2,5 %"). Nicht-brechendes
// Leerzeichen, damit Wert und Zeichen nicht umbrechen.
function formatRate(r: number) {
  return `${getNumberFormat({ maximumFractionDigits: 2 }).format(Number(r))} %`;
}

// Zins-Infozeile der Loan-Card (#569): Monatsrate + Zinsphasen. '' bei zinsfreien
// Darlehen, sodass die Karte unverändert bleibt.
export function loanInterestMeta(it: LoanInterest, loan: BudgetLoan) {
  const monthly = t('budget.loanMonthlyRate', { amount: formatLoanAmount(it.monthly_payment, loan) });
  // Variable Phase nur zeigen, wenn das Darlehen die Zinsbindung überhaupt erreicht;
  // ist es vorher getilgt, verhält es sich wie ein Festzinsdarlehen (#569).
  const hasVariablePhase = it.mode === 'fixed_then_variable' && it.remaining_after_binding > 0;
  let phase;
  if (hasVariablePhase) {
    phase = t('budget.loanRateFixedThenVariable', {
      fixed: formatRate(it.fixed_rate),
      until: it.binding_end_month ? formatBudgetMonth(it.binding_end_month) : '',
      variable: formatRate(it.followup_rate),
    });
  } else if (it.mode === 'variable') {
    // Ohne Zinsbindung darf die Karte keinen festen Zins behaupten (#569-Nachtrag).
    phase = t('budget.loanRateVariable', { rate: formatRate(it.fixed_rate) });
  } else {
    phase = t('budget.loanRateFixed', { rate: formatRate(it.fixed_rate) });
  }
  return `${monthly} · ${phase}`;
}

/**
 * Wann die naechste Rate faellig ist (#1631): das volle Datum, wenn das
 * Darlehen einen Faelligkeitstag hat (der Server liefert `next_due_date`, schon
 * auf den letzten Tag kuerzerer Monate geklemmt), sonst wie bisher der Monat.
 * Ein getilgtes Darlehen hat keine naechste Rate.
 *
 * Der Faelligkeitstag entscheidet, nicht das Datum (#1741): ohne Tag nennt der
 * Server fuer eine ueberfaellige Rate einen Tag ihres Budgetmonats. Das ist das
 * Datum, auf das gebucht wird, keine Faelligkeit - die Karte bleibt beim Monat.
 */
export function loanNextDueLabel(loan: BudgetLoan) {
  if (loan.due_day != null && loan.next_due_date) return dateText(loan.next_due_date);
  return loan.next_due_month ? formatBudgetMonth(loan.next_due_month) : t('budget.loanPaidStatus');
}

/**
 * Das Datum, auf das "Als bezahlt markieren" die naechste Rate bucht (#1631).
 *
 * Mit Faelligkeitstag der Tag IM MONAT, IN DEM DIE RATE FAELLIG IST - egal, ob
 * frueh oder spaet getippt wird: am 2. November fuer den 27. Oktober landet die
 * Buchung im Oktober. Ohne Faelligkeitstag ein Tag des Faelligkeitsmonats,
 * wenn dieser schon vorbei ist (#1741: eine nachgetragene Rate von 2022 gehoert
 * nicht in den Monat des Tippens); fuer die Rate des laufenden Monats liefert
 * der Server kein Datum, und es bleibt bei heute - dem Tag des Haushalts
 * (`todayKey()`), nicht dem des Geraets. Der Server rechnet das Datum, auch die
 * Frage "ist der Monat vorbei", die Seite reicht es nur durch.
 *
 * @returns {string} YYYY-MM-DD
 */
export function loanPaymentDate(loan: BudgetLoan) {
  return loan.next_due_date || todayKey();
}

export function renderLoanCard(loan: BudgetLoan): Markup {
  const paidPct = Math.min(100, Math.round((loan.paid_amount / loan.total_amount) * 100));
  const nextDue = loanNextDueLabel(loan);
  // is_settled statt der Raten-Zaehlung: ein frueh volltilgtes Zins-Darlehen hat
  // noch ungebuchte Plan-Raten, aber nichts mehr zu bezahlen (#954). Der Server
  // wiese die Buchung ohnehin mit 409 ab - der Knopf soll das nicht erst anbieten.
  // Führende Zahl ist bei verzinsten Darlehen die Restschuld, nicht die Summe der
  // Restraten: Letztere enthält die Zinsen der Restlaufzeit und weicht deshalb von
  // dem ab, was die Bank als offenen Betrag meldet. Bezugsgröße darunter ist dann
  // die Kreditsumme statt der Gesamtrückzahlung, damit Zähler und Nenner
  // zusammenpassen. Die Restzahlungssumme steht weiterhin im Report-Dialog.
  const interest = loan.interest;
  const leadAmount = interest ? loan.remaining_principal : loan.remaining_amount;
  const leadTotal = interest ? interest.principal : loan.total_amount;

  return html`
    <article class="budget-loan-card" data-loan-id="${loan.id}">
      <div class="budget-loan-card__main">
        <div class="budget-loan-card__title-row">
          ${/* Der Titel IST der Weg in den Bericht (Muster budget-account__main):
              * ein echter Knopf, damit Tastatur und Screenreader ihn erreichen.
              * EIN OEFFNEN-WEG (Critique 2026-10-16, D6): Titel und Karte
              * oeffnen; der Chevron ist weg (er heisst "navigiert", hier geht
              * ein Blatt auf), der Trichter steht als Eintrag im Mehr-Knopf -
              * ein Umschalter mit Haken, der Zustand bleibt ansagbar. */ nothing}
          <button type="button" class="budget-loan-card__open" data-loan-id="${loan.id}" aria-haspopup="dialog">
            <span class="budget-loan-card__title">${loan.title}</span>
          </button>
        </div>
        <div class="budget-loan-card__meta">${t(isBorrowedLoan(loan)
          ? 'budget.loanDirectionBorrowedBadge'
          : 'budget.loanDirectionLentBadge')} · ${loan.borrower} · ${t('budget.loanInstallmentMeta', {
          paid: loan.paid_installments,
          total: loan.installment_count,
        })}</div>
        ${loan.interest ? html`<div class="budget-loan-card__meta budget-loan-card__interest">${loanInterestMeta(loan.interest, loan)}</div>` : nothing}
      </div>
      <div class="budget-loan-card__amounts">
        ${/* DIE ZAHL ZUERST, DAS ETIKETT IN DER BEZUGSZEILE (R22, D9). Als
             Versal-Eyebrow ueber dem Betrag stand "RESTSCHULD" direkt neben der
             Kennzahl "Restschuld" der Seitenleiste - dasselbe Wort zweimal
             uebereinander, und die Karte begann mit einem Etikett statt mit
             ihrer Zahl. Gesagt werden muss es weiter (Restschuld ist nicht die
             Summe der Restraten), jetzt leise vor der Bezugsgroesse. */ nothing}
        <strong>${formatLoanAmount(leadAmount, loan)}</strong>
        <span>${interest ? html`<span class="budget-loan-card__amount-label">${t(isBorrowedLoan(loan) ? 'budget.loanRemainingPrincipal' : 'budget.loanOwedToYou')}</span> · ` : nothing}${t('budget.loanRemainingOf', { total: formatLoanAmount(leadTotal, loan) })}</span>
        ${loan.is_foreign_currency
          ? html`<span class="budget-loan-card__converted">${loanBudgetEquivalent(leadAmount, loan)}</span>`
          : nothing}
      </div>
      <div class="budget-loan-card__progress" role="progressbar"
           aria-valuenow="${paidPct}" aria-valuemin="0" aria-valuemax="100"
           aria-label="${t('budget.loanProgressLabel')}">
        <span data-bar-key="loan:${loan.id}" style="--bar-scale:${paidPct / 100}"></span>
      </div>
      <div class="budget-loan-card__footer">
        ${/* EINE DATUMSZEILE (Critique R24 G4-Budget-P3-7): "Naechste" und
            * "Ende voraussichtlich" standen als zwei Zeilen neben der
            * Endzone. Jetzt ein Satz; der Monat der letzten Rate (#1706)
            * faellt weg, wenn ihn der Server nicht kennt. */ nothing}
        <div class="budget-loan-card__dates">
          <span>${t('budget.loanNextDue', { month: nextDue })}${loan.projected_end_month ? html`<span class="budget-loan-card__end"> · ${t('budget.loanProjectedEnd', { month: formatBudgetMonth(loan.projected_end_month) })}</span>` : nothing}</span>
        </div>
        ${/* Bei `budget: read` gehen alle drei: Bearbeiten, Loeschen und das
            * Buchen einer Rate schreiben. Faelligkeit, Fortschritt und der
            * Bericht hinter der Karte bleiben - sie sind die Auskunft. */ nothing}
        ${/* EINE ZEILENBEDIENUNG (R14 P8): Bearbeiten und Loeschen stehen im
            * Bericht, den die Karte oeffnet (openLoanReport) - an der Karte
            * bleibt nur „Rate buchen". */ nothing}
        ${/* DIE ENDZONE DER KARTE IST DIE DER ZEILE (R23, Critique G4 "fuenf
            * Endzonen"): [eine Handlung][Mehr], unten rechts. Der Mehr-Knopf
            * stand zwischen Titel und Betrag, mitten in der Karte - an keiner
            * Kante, an der eine Zeile, ein Konto oder ein Abo ihn fuehrt. */ nothing}
        <div class="budget-loan-card__endzone">
        ${readOnly() ? nothing : html`<div class="budget-loan-card__actions">
          ${/* Sekundaer, nicht primaer (Critique 2026-09-25): drei Darlehen
              * zeigten drei violette Primaerknoepfe nebeneinander, und keiner
              * war der Weg der Seite. Der steht im Kopf („+ Darlehen"). */ nothing}
          <button class="btn btn--secondary btn--sm" data-action="loan-pay" data-id="${loan.id}" ?disabled=${loan.is_settled}>
            ${t(isBorrowedLoan(loan) ? 'budget.loanBookInstallment' : 'budget.loanReceiveRepayment')}
          </button>
        </div>`}
          ${foreign(rowMenuHtml({
    id: `budget-loan-menu-${loan.id}`,
    label: t('common.moreActionsNamed', { name: loan.title }),
    className: 'budget-loan-card__more',
    items: [
      { action: 'loan-filter', id: loan.id, icon: 'filter', label: t('budget.filterLoanTransactions'),
        checked: state.loanFilterId === loan.id },
    ],
  }))}
        </div>
      </div>
    </article>
  `;
}
