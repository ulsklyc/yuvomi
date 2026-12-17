/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { wireTablist } from '/utils/tablist.js';
import { attachSegmentIndicator } from '/utils/segment-indicator.js';
import { t } from '/i18n.js';
import { foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { LOAN_SORTS, DEFAULT_LOAN_SORT, normalizeLoanSort, sortLoans, groupLoans } from '/utils/loan-order.js';
import { rowMenuHtml } from '/utils/row-action.js';
import { metricGlanceHtml } from '/utils/metric-glance.js';
import { emptyStateHTML } from '/utils/empty-state.js';
import { LOAN_SORT_KEY } from '../constants.ts';
import { state, budgetMod, budgetHooks } from '../state.ts';
import { readOnly } from '../read-only.ts';
import { amountByRole, isBorrowedLoan, formatEntryDate } from '../format.ts';
import { showBudgetError } from '../refusals.ts';
import { refocusSegmented } from '../shell/fit.ts';
import { entryPaint, paintAttrs } from './entry-rows.ts';
import { renderLoanCard } from './loan-card.ts';
import { plannedToggleLabel } from './ledger.ts';
import { markLoanPayment, deleteLoanPayment } from '../dialogs/loan-save.ts';
import { openBudgetModal } from '../dialogs/entry-form.ts';
import { openLoanReport } from '../dialogs/loan-report.ts';
import { optionalAttr } from '../attrs.ts';
import type { BudgetEntry, BudgetLoan, LoanPayment } from '../types.ts';
import { showToast } from '/utils/toast-show.js';

type TargetEvent = Event & { target: any; currentTarget: any };

/**
 * Die Kennzahlen der Darlehenssumme, nach Richtung getrennt (Re-Critique
 * 2026-10-17, P1). Aufgenommenes ist eine Schuld, Verliehenes ein Anspruch:
 * EINE Summe über beide stand als "Restschuld" auf der Karte und machte die
 * 800 EUR an Onkel Mike zu Schulden des Haushalts. Mit nur einer Richtung
 * bleibt es bei drei Karten (offen, Raten offen, bezahlt bzw. zurückerhalten);
 * mit beiden stehen Schuld und Anspruch nebeneinander, die Ratenzahl fällt weg,
 * weil sie über beide addiert wieder mischte.
 * @returns {{label: string, value: string}[]} erste Karte = Führungszahl
 */
function loanSummaryCards(summary: Record<string, any>): Array<{ label: string; value: string }> {
  const money = (n: number | null | undefined): string => amountByRole(n ?? 0, 'total').text;
  const dirs = summary.by_direction;
  // Ohne Aufteilung (alte Server-Antwort) bleibt die bisherige Gesamtsicht.
  const borrowed = dirs ? (dirs.borrowed?.count ? dirs.borrowed : null) : summary;
  const lent = dirs?.lent?.count ? dirs.lent : null;
  const cards: Array<{ label: string; value: string }> = [];
  if (borrowed) {
    cards.push({
      label: t(borrowed.has_interest ? 'budget.loanRemainingPrincipal' : 'budget.loanRemainingAmount'),
      value: money(borrowed.remaining_principal ?? borrowed.remaining_amount),
    });
  }
  if (lent) cards.push({ label: t('budget.loanOwedToYou'), value: money(lent.remaining_principal ?? lent.remaining_amount) });
  if (borrowed && lent) {
    cards.push({ label: t('budget.loanPaidAmount'), value: money(borrowed.paid_amount) });
    cards.push({ label: t('budget.loanReceivedAmount'), value: money(lent.paid_amount) });
    return cards;
  }
  const only = borrowed || lent;
  cards.push({ label: t('budget.loanRemainingInstallments'), value: String(only.remaining_installments ?? 0) });
  cards.push({ label: t(borrowed ? 'budget.loanPaidAmount' : 'budget.loanReceivedAmount'), value: money(only.paid_amount) });
  return cards;
}

function renderLoansDashboard(): Markup {
  const loans = state.loans?.loans ?? [];
  if (!loans.length) return nothing;

  const summary = state.loans?.summary ?? {};
  const visibleLoans = filteredLoans();

  const cards = loanSummaryCards(summary);
  const [leadCard, ...restCards] = cards;
  /* EINE KENNZAHL OBEN, KEIN TURM (R24, E2; Critique G4-Budget-P2-3). Bis R24
   * standen rechts vier Karten (Restschuld, Steht dir zu, Bezahlt,
   * Zurueckerhalten) neben den Darlehen, mobil dieselben hinter einem
   * Aufklapper. Jetzt EINE Zeile in jeder Breite: die Restschuld fuehrt, zwei
   * Nebenwerte stehen daneben; was die Karten einzeln sagen (gezahlt, offen
   * je Darlehen), steht an jeder Karte.
   *
   * DER KOPF BEGINNT AN DER KANTE DER LISTE (Critique G4-Budget-P2-5): das
   * Segment Aktiv/Bezahlt/Alle stand rechtsbuendig ohne Titel, links 470px
   * leer. Jetzt steht es vorn wie ein Abschnittskopf (`section-toolbar`), die
   * Werkzeuge am Ende; ein sichtbarer Titel "Darlehen" wiederholte nur den
   * Reiter (test:typography), er bleibt fuer die Gliederung unsichtbar. */
  return html`
    <section class="budget-loans">
      ${foreign(metricGlanceHtml({
    label: leadCard.label,
    value: leadCard.value,
    lead: true,
    everywhere: true,
    flows: restCards.map((card) => ({ label: card.label, amount: card.value })),
  }))}
      <div class="budget-loans__header section-toolbar">
        <!-- Unsichtbar wie bei den Konten: sichtbar wiederholte der Titel nur
             den Reiter "Darlehen" (test:typography). -->
        <h2 class="sr-only" tabindex="-1">${t('budget.loansTitle')}</h2>
        <!-- Einfachauswahl, keine Sicht: role="radiogroup" statt des früheren
             role="group", damit der Zustand angesagt wird UND die geteilte
             Verhaltensschicht Pfeiltasten liefert (Critique 2026-07-30, P1). -->
        <div class="segmented budget-loans__filters" role="radiogroup" aria-label="${t('budget.loanStatusFilterLabel')}">
          ${[['active', 'budget.loanStatusActive'], ['paid', 'budget.loanStatusPaid'], ['all', 'budget.loanStatusAll']]
            .map(([id, key]) => {
              const on = state.loanStatusFilter === id;
              return html`<button class="segmented__item${on ? ' is-active' : ''}"
                  type="button" role="radio" data-tab-id="${id}" aria-checked="${on}"
                  tabindex="${on ? '0' : '-1'}">${t(key)}</button>`;
            })}
        </div>
        ${state.loanFilterId ? html`<span class="budget-list-header__filter">${activeLoanLabel()}</span>` : nothing}
        ${loanSortNote()}
        <div class="panel-head__actions">
          ${state.loanFilterId ? html`
          <button class="btn btn--secondary btn--sm" type="button" id="budget-clear-loan-filter">
            <i data-lucide="x" aria-hidden="true"></i>${t('budget.clearLoanFilter')}
          </button>` : nothing}
          ${loanToolsMenu()}
        </div>
      </div>
      ${summary.has_foreign_currency ? html`<p class="form-hint budget-loan-hint">${t('budget.loanSummaryConverted', {
        currency: summary.currency || state.currency,
      })}</p>` : nothing}
      ${visibleLoans.length ? html`
        <div class="budget-loans__list">
          ${loanList(visibleLoans)}
        </div>
      ` : html`
        <div class="budget-loans__empty">${t('budget.loansEmpty')}</div>
      `}
      ${renderLoanTransactions(visibleLoans)}
    </section>
  `;
}

function filteredLoans(): BudgetLoan[] {
  const loans = state.loans?.loans ?? [];
  return sortLoans(loans.filter((loan) => {
    const matchesStatus = state.loanStatusFilter === 'all' || loan.status === state.loanStatusFilter;
    const matchesLoan = !state.loanFilterId || loan.id === state.loanFilterId;
    return matchesStatus && matchesLoan;
  }), loanSort()) as BudgetLoan[];
}

/**
 * Die gewaehlte Sortierung. Beim ersten Zeichnen des Reiters aus dem
 * Geraetespeicher gelesen, danach aus dem State - gelesen wird dort, wo der
 * Wert gebraucht wird, damit kein Seitenaufbau ihn vergessen kann.
 */
function loanSort(): string {
  if (state.loanSort == null) {
    let stored = null;
    try { stored = localStorage.getItem(LOAN_SORT_KEY); } catch { /* Private-Mode: Voreinstellung */ }
    state.loanSort = normalizeLoanSort(stored);
  }
  return state.loanSort;
}

// Die Koepfe der Gruppen tragen die Woerter, die schon an Karte und Filter
// stehen - dieselbe Sache heisst auf der Seite nicht zweimal verschieden.
const LOAN_GROUP_LABELS: Record<string, string> = {
  borrowed: 'budget.loanDirectionBorrowedBadge',
  lent: 'budget.loanDirectionLentBadge',
  paid: 'budget.loanStatusPaid',
};

/**
 * Die Karten der Liste. In einer Geld-Sortierung mit beiden Richtungen stehen
 * sie in Gruppen (aufgenommen, verliehen, bezahlt) unter einem Gruppentitel
 * (`.list-group__title`, DESIGN.md "Ueberschrift ueber Inhalt"); sonst ohne.
 * `visibleLoans` ist schon sortiert, gruppiert wird dieselbe Menge.
 */
function loanList(visibleLoans: BudgetLoan[]): Markup[] {
  const groups = groupLoans(visibleLoans, loanSort());
  if (!groups) return visibleLoans.map(renderLoanCard);
  return groups.map((group) => html`
          <h3 class="list-group__title budget-loans__group" data-loan-group="${group.id}">${t(LOAN_GROUP_LABELS[group.id])}</h3>
          ${(group.loans as BudgetLoan[]).map(renderLoanCard)}`);
}

/**
 * Die Statuszeile der Sortierung (Entscheidung Ulas, 2026-10-08): die Wahl
 * wird gemerkt, also steht die Liste nach einer Woche evtl. anders da als
 * erwartet - dann sagt die Zeile, wonach. In der Voreinstellung steht nichts.
 * Dieselbe leise Zeile wie der Darlehens-Filter darueber, als echter Knopf:
 * ein Tipp oeffnet das Sortiermenue (wireLoansPage).
 */
function loanSortNote(): Markup {
  const sort = loanSort();
  if (sort === DEFAULT_LOAN_SORT) return nothing;
  return html`<button type="button" class="budget-list-header__filter budget-loans__sort-note" id="budget-loan-sort-note"
                  aria-haspopup="menu" aria-controls="budget-loan-tools-menu">${t('budget.loanSortActive', { sort: t(LOAN_SORT_LABELS[sort]) })}</button>`;
}

const LOAN_SORT_LABELS: Record<string, string> = {
  start: 'budget.loanSortStart',
  rate: 'budget.loanSortRate',
  balance: 'budget.loanSortBalance',
};

/**
 * Das Werkzeug-Menue der Darlehen (#1706; Muster: toolsMenuHtml der Abos,
 * documentsToolsMenuMarkup): die Sortierung als Einfachauswahl mit Haken. Sie
 * ordnet nur und schreibt nichts - bei `budget: read` bleibt sie stehen.
 *
 * KEIN RAT: die Eintraege nennen, wonach geordnet wird, nicht was zu tun ist.
 * Welches Darlehen zuerst getilgt wird, entscheidet, wer seine Vertraege
 * kennt (#935).
 */
function loanToolsMenu(): Markup {
  const label = t('common.moreActions');
  return html`
    <button type="button" class="btn btn--secondary btn--icon budget-loan-tools popover-menu__trigger"
            popovertarget="budget-loan-tools-menu" aria-haspopup="menu" aria-expanded="false"
            aria-label="${label}" title="${label}">
      <i data-lucide="ellipsis" class="icon-md" aria-hidden="true"></i>
    </button>
    <div class="popover-menu budget-loan-tools-menu" id="budget-loan-tools-menu" popover role="menu" aria-label="${label}">
      <div class="popover-menu__group" role="group" aria-labelledby="budget-loan-tools-sort-label">
        <div class="popover-menu__label" id="budget-loan-tools-sort-label">${t('budget.loanSortLabel')}</div>
        ${LOAN_SORTS.map((id) => {
    const on = loanSort() === id;
    return html`
        <button type="button" role="menuitemradio" aria-checked="${on}" class="popover-menu__item" data-loan-sort="${id}">
          <i data-lucide="check" class="icon-md popover-menu__item-check${on ? '' : ' popover-menu__item-check--hidden'}" aria-hidden="true"></i><span>${t(LOAN_SORT_LABELS[id])}</span>
        </button>`;
  })}
      </div>
    </div>`;
}

function activeLoanLabel() {
  const loan = state.loans.loans.find((item) => item.id === state.loanFilterId);
  return loan ? t('budget.loanFilterActive', { title: loan.title }) : '';
}

function loanPaymentsFor(loans: BudgetLoan[]): Array<LoanPayment & { loan: BudgetLoan }> {
  // Gleichstand (selber Tag, selbe Ratennummer an zwei Darlehen) bricht die
  // Reihenfolge des SERVERS, nicht die der Karten: sonst tauschte die
  // Sortierwahl der Darlehen (#1706) Zeilen in der Ratenliste. Gesammelt wird
  // deshalb in der Liste des Servers, und die Sortierung ist stabil - die
  // gezeigten Darlehen sind ein Ausschnitt daraus (filteredLoans), ein Rang mit
  // Rueckfall fuer ein fremdes Darlehen war unerreichbar (#3342).
  const shown = new Set(loans.map((loan) => loan.id));
  return (state.loans?.loans ?? []).filter((loan) => shown.has(loan.id))
    .flatMap((loan) => (loan.payments ?? []).map((payment) => ({ ...payment, loan })))
    .sort((a, b) => (new Date(b.paid_date!) as unknown as number) - (new Date(a.paid_date!) as unknown as number)
      || b.installment_number! - a.installment_number!);
}

/**
 * DIE RATEN ZEIGEN DIE LETZTEN SECHS (R20, Re-Critique 2026-10-17 A4 P3). Die
 * Liste war unbegrenzt: mit einem Baukredit standen 16 Raten (mobil 1376px)
 * zwischen den Darlehenskarten und dem Seitenende, alle mit demselben Titel.
 * Die neuesten sechs stehen offen, der Rest hinter "Alle anzeigen (n)" -
 * derselbe Knopf und dieselbe Mechanik wie "Geplant" im Hauptbuch (die
 * uebrigen Zeilen sind gerendert und per `display` aus dem Fluss, also kein
 * Tab-Stopp). Der Zustand gilt fuer die Sitzung der Seite.
 */
const LOAN_PAYMENTS_PREVIEW_ROWS = 6;

export function renderLoanTransactions(loans: BudgetLoan[]): Markup {
  const payments = loanPaymentsFor(loans);
  if (!payments.length) return nothing;
  const expanded = Boolean(state.loanPaymentsExpanded);
  const more = payments.length - LOAN_PAYMENTS_PREVIEW_ROWS;
  const row = ({ loan, ...payment }: LoanPayment & { loan: BudgetLoan }, i: number) => renderLoanPaymentEntry(loan, payment, { more: i >= LOAN_PAYMENTS_PREVIEW_ROWS });
  const toggle = more > 0 ? html`
      <button type="button" class="budget-planned-toggle" data-action="toggle-loan-payments"
              aria-expanded="${expanded ? 'true' : 'false'}" aria-controls="budget-loan-transactions-list">
        <i data-lucide="chevron-down" class="icon-sm budget-planned-toggle__icon" aria-hidden="true"></i>
        <span class="budget-planned-toggle__label">${plannedToggleLabel(expanded, payments.length)}</span>
      </button>` : nothing;

  return html`<div class="budget-loan-transactions${expanded ? ' is-expanded' : ''}">
    <h2 class="budget-loan-transactions__title u-section-title">${t('budget.loanTransactions')}</h2>
    ${/* Traeger wie das Hauptbuch (Re-Critique 2026-09-28 P1-1): vorher lagen
        * die Raten nackt auf der Buehne, der einzige Tab ohne Flaeche. */ nothing}
    <div class="row-carrier budget-loan-transactions__list" id="budget-loan-transactions-list">
      ${payments.map(row)}${toggle}
    </div>
  </div>`;
}

/* Wie togglePlanned(): ohne Neuaufbau, der Knopf behaelt Fokus und Platz. */
function toggleLoanPayments(button: Element): void {
  const section = button.closest('.budget-loan-transactions');
  if (!section) return;
  const expanded = !section.classList.contains('is-expanded');
  state.loanPaymentsExpanded = expanded;
  section.classList.toggle('is-expanded', expanded);
  button.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  const label = button.querySelector('.budget-planned-toggle__label');
  const count = section.querySelectorAll('.budget-entry--loan').length;
  if (label) label.textContent = plannedToggleLabel(expanded, count);
}

/**
 * Rate als Zeilen-Ansicht: Betrag in DARLEHENSWÄHRUNG, Vorzeichen aus der Richtung.
 *
 * Nur zum Anzeigen. Der gekoppelte Budget-Eintrag steht in Budget-Währung und trägt
 * Felder, die hier nicht vorkommen - Konto, Sichtbarkeit, Belege. Wer dieses Objekt
 * bearbeiten liesse, schriebe den Ratenbetrag als Budget-Betrag zurück und räumte
 * nebenbei jedes Feld ab, das der Nachbau nicht kennt. Das Bearbeiten lädt deshalb
 * den echten Eintrag, siehe openLoanPaymentEntry().
 */
function loanPaymentToEntry(loan: BudgetLoan, payment: LoanPayment) {
  if (!payment.budget_entry_id) return null;
  return {
    id: payment.budget_entry_id,
    // Fallbacks über t() bzw. leer: der frühere hartkodierte englische Titel und
    // die deutsche Kategorie „Geschenke & Transfers" waren in 22 von 23 Sprachen
    // falsch — und die Kategorie ist längst ein Key, kein Anzeigename.
    title: payment.entry_title || t('budget.loanPaymentTitle', { borrower: loan.borrower }),
    // budget_loan_payments.amount ist per CHECK immer positiv (Betrag der Rate);
    // das Vorzeichen trägt der gekoppelte Budget-Eintrag - ohne die Spiegelung
    // stünde eine Ausgabe in der Zeile als Einnahme.
    amount: (isBorrowedLoan(loan) ? -1 : 1) * Number(payment.amount || 0),
    category: payment.entry_category || '',
    subcategory: payment.entry_subcategory || '',
    date: payment.paid_date,
    is_recurring: payment.entry_is_recurring || 0,
    recurrence_parent_id: payment.entry_recurrence_parent_id || null,
  };
}

/**
 * Der Titel einer Ratenzeile im Darlehen-Reiter: der Gegenpartner, oder der
 * Name des Darlehens, wenn der Partner fehlt oder ein zweites Darlehen ihn
 * teilt (zwei Kredite bei derselben Bank waeren sonst wieder ununterscheidbar).
 * @param {{id: number, title?: string, borrower?: string}} loan
 * @param {Array<{id: number, borrower?: string}>} [loans]
 * @returns {string}
 */
export function loanRowTitle(loan: BudgetLoan, loans: BudgetLoan[] = state.loans?.loans ?? []): string {
  const partner = String(loan?.borrower ?? '').trim();
  if (!partner) return loan?.title ?? '';
  const key = partner.toLocaleLowerCase();
  const shared = loans.some((other) => other.id !== loan.id
    && String(other.borrower ?? '').trim().toLocaleLowerCase() === key);
  return shared ? (loan.title || partner) : partner;
}

export function renderLoanPaymentEntry(loan: BudgetLoan, payment: LoanPayment, { more = false }: { more?: boolean } = {}): Markup {
  const entry = loanPaymentToEntry(loan, payment);
  const installment = t('budget.loanInstallmentNumber', {
    number: payment.installment_number,
    total: loan.installment_count,
  });
  // DIE ZEILE NENNT DEN PARTNER, NICHT DIE GATTUNG (R19, Critique 2026-10-16 P2).
  // Der Titel des gekoppelten Eintrags beginnt immer mit dem generierten
  // "Darlehensrueckzahlung: " (server/routes/budget/loans.js) - mobil stand in
  // jeder Zeile "Darlehensrueckzahlu...", 32 Texte gekappt, die Zeilen waren
  // ununterscheidbar. Hier steht der Gegenpartner; teilen sich zwei Darlehen
  // denselben, der Name des Darlehens. Die Meta-Zeile sagt Datum und Rate,
  // das Darlehen steht schon im Titel. Der Eintrag im Hauptbuch behaelt seinen
  // Titel - dort braucht die Zeile die Gattung, hier steht sie im Abschnitt.
  // KEIN HAENGENDER PUNKT (R20, Re-Critique 2026-10-17): schmal brach die
  // Meta-Zeile hinter "01.07.2026 ·" um, und der Trenner hing am Zeilenende.
  // Datum und Rate sind zwei Stuecke einer umbrechenden Flex-Zeile, der Trenner
  // gehoert zur Rate (budget.css `.budget-entry__sep`) und steht links neben
  // ihr; faellt die Rate in die zweite Zeile, liegt er links ausserhalb der
  // Zeile und ist abgeschnitten.
  const meta = html`<span class="budget-entry__date">${formatEntryDate(payment.paid_date)}</span><span class="budget-entry__installment"><span class="budget-entry__sep" aria-hidden="true">·</span>${installment}</span>`;
  const rowTitle = loanRowTitle(loan);
  const borrowed = isBorrowedLoan(loan);
  const flow = borrowed ? 'expenses' : 'income';
  // Rolle `flow` wie in der Einträge-Liste: das Vorzeichen kommt aus dem Zahlformat,
  // nicht aus einem vorangestellten '+' - sonst steht es in RTL-Locales falsch.
  const amountText = amountByRole(
    (borrowed ? -1 : 1) * Number(payment.amount || 0),
    'flow',
    { currency: loan?.currency || state.currency }
  ).text;

  return html`
    <div class="list-row budget-entry budget-entry--loan${more ? ' budget-entry--more' : ''}" data-loan-payment-id="${payment.id}" data-loan-id="${loan.id}" ${optionalAttr('data-entry-id', entry ? String(entry.id) : '')}>
      <div class="budget-entry__indicator budget-entry__indicator--${flow}" ${flow === 'expenses' && entry ? entryPaint()(entry.category) : paintAttrs('', '')}></div>
      <div class="list-row__main">
        <div class="list-row__name budget-entry__title">${rowTitle}</div>
        <div class="list-row__meta budget-entry__meta">${meta}</div>
      </div>
      <div class="budget-entry__amount budget-entry__amount--${flow}">${amountText}</div>
      ${readOnly() ? nothing : html`<div class="list-row__actions">
        ${/* EIN MEHR-KNOPF (Entscheidung 2026-10-07): je Tilgungszeile standen
             Stift und Papierkorb. Die Eintraege tragen dieselben data-Attribute
             wie die Knoepfe vorher - wireLoanPaymentActions bindet sie unveraendert. */ nothing}
        ${foreign(rowMenuHtml({
          id: `loan-payment-menu-${payment.id}`,
          label: t('common.moreActionsNamed', { name: `${rowTitle} · ${installment}` }),
          items: [
            entry ? { action: 'loan-payment-edit', icon: 'pencil', label: t('common.edit'),
              attrs: { 'data-loan-id': loan.id, 'data-payment-id': payment.id, 'data-entry-id': entry.id } } : null,
            { action: 'loan-payment-delete', icon: 'trash-2', label: t('common.delete'), danger: true,
              attrs: { 'data-loan-id': loan.id, 'data-payment-id': payment.id, 'data-entry-id': entry?.id ?? '' } },
          ],
        }))}
      </div>`}
    </div>
  `;
}

export function renderLoansPage(): Markup {
  const loans = state.loans?.loans ?? [];
  if (!loans.length) {
    // Ohne Beschreibung: sie schickte „ueber die +-Schaltflaeche" zu einem
    // Weg, den der Knopf darunter selbst ist (Critique 2026-09-25).
    const ro = readOnly();
    return html`<div class="budget-tab-panel page-scrollport budget-tab-panel--loans" data-scroll-port="budget">
      ${foreign(emptyStateHTML({
    icon: 'hand-coins',
    title: t('budget.loansEmpty'),
    action: ro ? null : { tone: 'secondary', label: t('budget.newLoan'), icon: 'plus', attrs: { id: 'budget-empty-loan' } },
  }))}
    </div>`;
  }

  return html`<div class="budget-tab-panel page-scrollport budget-tab-panel--loans" data-scroll-port="budget">
    ${renderLoansDashboard()}
  </div>`;
}

/**
 * Oeffnet den Bericht eines Darlehens - ueber den Titelknopf (Tastatur,
 * Screenreader) und ueber die Kartenflaeche (Zeiger). Bearbeiten und Loeschen
 * stehen allein im Bericht (R14 P8); ohne den Knopf kam die Tastatur nie
 * dorthin (Re-Critique 2026-09-28 R15 A5 P1-1, WCAG 2.1.1).
 * @param {ParentNode} root
 * @param {(loan: object) => void} [open]
 */
export function wireLoanCards(root: ParentNode, open: (loan: BudgetLoan) => void = openLoanReport) {
  const openById = (id: string): void => {
    const loan = state.loans?.loans?.find((item) => item.id === parseInt(id, 10));
    if (loan) open(loan);
  };
  root.querySelectorAll<HTMLElement>('.budget-loan-card__open[data-loan-id]').forEach((btn) => {
    btn.addEventListener('click', () => openById(btn.dataset.loanId as string));
  });
  root.querySelectorAll<HTMLElement>('.budget-loan-card[data-loan-id]').forEach((card) => {
    card.addEventListener('click', (event: TargetEvent) => {
      // Knoepfe tragen ihre eigene Handlung - der Titelknopf oeffnet schon
      // selbst, "Rate buchen" und der Filter sollen den Bericht nicht mitoeffnen.
      // Das Menue des Mehr-Knopfs haengt im DOM der Karte: ein Tipp auf seine
      // Polsterung ist kein Tipp auf die Karte.
      if (event.target.closest('button, a, .popover-menu')) return;
      openById(card.dataset.loanId as string);
    });
  });
}

export function wireLoansPage() {
  budgetMod._container!.querySelector('[data-action="toggle-loan-payments"]')?.addEventListener('click', (e) => toggleLoanPayments(e.currentTarget as Element));
  budgetMod._container!.querySelector('#budget-empty-loan')?.addEventListener('click', () => openBudgetModal({ mode: 'create', initialType: 'loan' }));
  budgetMod._container!.querySelector('#budget-clear-loan-filter')?.addEventListener('click', () => {
    state.loanFilterId = null;
    budgetHooks.renderBody!();
  });
  // Geteilte Verhaltensschicht statt eigener Klick-Handler: dieselbe Grammatik
  // wie die Haupt-Tabs, im select-Modus (Einfachauswahl statt Sichtwechsel).
  wireTablist(budgetMod._container!.querySelector<HTMLElement>('.budget-loans__filters')!, {
    activeId: state.loanStatusFilter,
    activeClass: 'is-active',
    mode: 'select',
    onChange: (id) => {
      state.loanStatusFilter = id;
      budgetHooks.renderBody!();
      refocusSegmented('.budget-loans__filters');
    },
  });
  // Die Statuszeile oeffnet dasselbe Menue wie der Mehr-Knopf. Kein zweites
  // `popovertarget`: das Menue richtet sich am ERSTEN sichtbaren Ausloeser aus
  // (popover-menu.js triggerOf) und haenge sonst immer an der Zeile.
  budgetMod._container!.querySelector('#budget-loan-sort-note')?.addEventListener('click', () => {
    budgetMod._container!.querySelector<HTMLElement>('#budget-loan-tools-menu')?.showPopover?.();
  });
  budgetMod._container!.querySelector('#budget-loan-tools-menu')?.addEventListener('click', (e: TargetEvent) => {
    const item = e.target.closest('[data-loan-sort]');
    if (!item) return;
    state.loanSort = normalizeLoanSort(item.dataset.loanSort);
    try { localStorage.setItem(LOAN_SORT_KEY, state.loanSort); } catch { /* Private-Mode: nur diese Sitzung */ }
    budgetHooks.renderBody!();
    // Der Eintrag lag im Menue, das mit dem Neuaufbau verschwindet - der Fokus
    // geht an dessen Knopf zurueck statt auf <body>.
    budgetMod._container!.querySelector<HTMLElement>('.budget-loan-tools')?.focus();
  });
  // renderBody() baut die Leiste bei jedem Wechsel neu: der Schluessel laesst
  // die neue Kapsel von der Stelle der alten gleiten.
  const loanFilters = budgetMod._container!.querySelector<HTMLElement>('.budget-loans__filters');
  if (loanFilters) attachSegmentIndicator(loanFilters, { key: 'budget-loan-filter' });
  wireLoanCards(budgetMod._container!);
  budgetMod._container!.querySelectorAll<HTMLElement>('[data-action="loan-pay"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await markLoanPayment(parseInt(btn.dataset.id!, 10));
    });
  });
  budgetMod._container!.querySelectorAll<HTMLElement>('[data-action="loan-filter"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = parseInt(btn.dataset.id!, 10);
      state.loanFilterId = state.loanFilterId === id ? null : id;
      budgetHooks.renderBody!();
    });
  });
  budgetMod._container!.querySelectorAll<HTMLElement>('[data-action="loan-payment-edit"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openLoanPaymentEntry(parseInt(btn.dataset.loanId!, 10), parseInt(btn.dataset.paymentId!, 10));
    });
  });
  budgetMod._container!.querySelectorAll<HTMLElement>('[data-action="loan-payment-delete"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await deleteLoanPayment(parseInt(btn.dataset.loanId!, 10), parseInt(btn.dataset.paymentId!, 10));
    });
  });
}

/**
 * Öffnet den Bearbeiten-Dialog einer Rate mit dem ECHTEN Budget-Eintrag.
 *
 * Der Drilldown liefert dieselbe Zeile, die auch die Eintragsliste bearbeitet: Betrag
 * in Budget-Währung, Konto, Sichtbarkeit, Belege, Darlehens-Kopplung. Aus der Rate ein
 * Eintragsobjekt zu bauen hiesse, denselben Datensatz ein zweites Mal und unvollständig
 * zu führen, und jedes dabei fehlende Feld wird beim Speichern stillschweigend geleert.
 */
async function openLoanPaymentEntry(loanId: number, paymentId: number) {
  if (readOnly()) return;
  try {
    const res = await api.get(`/budget?loan_id=${loanId}`);
    const entry = (res.data ?? []).find((e: BudgetEntry) => e.loan_payment_id === paymentId);
    if (!entry) {
      showToast(t('common.unknownError'), 'danger');
      return;
    }
    openBudgetModal({ mode: 'edit', entry });
  } catch (err) {
    showBudgetError(err);
  }
}
