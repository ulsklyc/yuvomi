/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { state, budgetMod } from './state.ts';
import { tabCaps, tabFromQuery, tabSearch, writeTabToUrl } from './tabs.ts';
import { readOnly, READ_SAFE_ACTIONS, WRITE_HOOKS, readOnlyLatch } from './read-only.ts';
import { subcategoryChoice } from './categories.ts';
import { viewCurrency, sumText, groupAccountsByType } from './accounts.ts';
import { transferSummary, summaryWith, currentMonth } from './format.ts';
import { LOAN_REFUSALS, loanSaveError, BUDGET_REFUSALS, budgetError, showBudgetError } from './refusals.ts';
import { responsiblePicker, responsibleFilterName, toggleResponsibleFilter, responsibleFilterLabel } from './responsible.ts';
import { syncHeadFit } from './shell/fit.ts';
import { loadAccounts, loadMonth } from './data.ts';
import { listToolsMenu } from './views/ledger-tools.ts';
import { entryRows } from './views/entry-rows.ts';
import { renderLoanCard, loanNextDueLabel, loanPaymentDate } from './views/loan-card.ts';
import { visibleEntries, renderEntries, splitLedger, ledgerSections, togglePlanned, PLANNED_PREVIEW_ROWS, ledgerStatusText } from './views/ledger.ts';
import { renderTrend, categoryBlocks, chartHasMore, chartSummary, renderCategoryBars, balanceGlance, CHART_LEAD, toggleCategoryChart, renderSubcategoryBreakdowns, toggleBalanceDetails } from './views/overview.ts';
import { loanFormFields, wireLoanFormFields } from './dialogs/loan-form.ts';
import { occurrenceSeriesBody, anchorSeriesBody, deleteEntrySeries } from './dialogs/series.ts';
import { deleteEntry, openConfirmBookingModal } from './entry-actions.ts';
import { markLoanPayment, saveLoanFromPanel, openLoanModal } from './dialogs/loan-save.ts';
import { entryFormErrors, bindEntryAccountCurrency, newEntryDefaultDate, openBudgetModal } from './dialogs/entry-form.ts';
import { openEntryReadView, entryReadSections } from './dialogs/entry-read.ts';
import { openAccountReadView, openAccountModal } from './dialogs/account.ts';
import { loanReportDetails } from './dialogs/loan-report.ts';
import { renderAccountsPage } from './views/accounts.ts';
import { renderLoansPage, wireLoanCards, renderLoanPaymentEntry, loanRowTitle, renderLoanTransactions } from './views/loans.ts';
import { clearBudgetFilters, onBudgetBodyClick, toggleCategoryFilter, toggleSubcategoryFilter, focusFilterResult } from './views/filters.ts';
import { monthNav, resetSessionFilters, syncCurrentButton, stepPeriod, jumpToCurrentPeriod, changeTab } from './shell/nav.ts';
import { updateTabs, renderBody, budgetChip } from './views/body.ts';

// Nur fuer Tests (Muster wie calendar.js/meals.js): der Zeitraum-Kopf und die
// Sichtbarkeitsregel des „Aktuell"-Resets sind verhaltensgetrieben gepinnt
// (test-budget-ui.js, #1164) - gerendertes Markup und echte Sync-Funktion
// statt Quelltext-Regex.
const testDoor = {
  entryFormErrors,
  // #2443: der Stepper weicht, wenn der Titel neben ihm nicht ganz steht.
  syncHeadFit,
  // R24 S10-F3: der Tipp auf ein Konto oeffnet sein Leseblatt (test-budget-readonly-ui.js).
  openAccountReadView,
  // R24 E1: der Tipp auf eine Buchung oeffnet das Leseblatt (test-budget-readonly-ui.js).
  openEntryReadView,
  // #2302: der Betrag im Buchungsdialog folgt der Waehrung des Kontos.
  bindEntryAccountCurrency,
  // #2302: im Kontofilter steht die Uebersicht in der Waehrung des Kontos.
  viewCurrency, sumText, transferSummary, entryRows, renderTrend,
  monthNav,
  // #1775: das Datum eines neuen Eintrags folgt dem gezeigten Zeitraum.
  newEntryDefaultDate,
  // #1648: die EINE Feldliste des Darlehens und ihre Verdrahtung, als Programm.
  loanFormFields,
  wireLoanFormFields,
  // #1656: Absage des Servers -> Feld und Satz.
  LOAN_REFUSALS,
  loanSaveError,
  // #1593: was beim Betreten der Seite zurueckfaellt.
  resetSessionFilters,
  visibleEntries,
  // #1668: dasselbe fuer den Rest der Seite.
  BUDGET_REFUSALS,
  budgetError,
  showBudgetError,
  // #1546: was "alle kuenftigen" aus einem Vorkommen an die Serie schickt.
  occurrenceSeriesBody,
  // #1035: dasselbe von der ersten Buchung aus - mit Rhythmus, Werte nur geaendert.
  anchorSeriesBody,
  // Critique 2026-09-25, Mobil: Top-3-Auswahl des Diagramms und das EINE
  // Werkzeug-Menue der Buchungsliste, als Programm statt als Quelltext.
  categoryBlocks,
  chartHasMore,
  chartSummary,
  renderCategoryBars,
  balanceGlance,
  listToolsMenu,
  CHART_LEAD,
  syncCurrentButton,
  tabCaps,
  tabFromQuery,
  // R8 H5/H6: Adresse je Reiter und die mitrechnende Bilanz beim Loeschen.
  tabSearch,
  writeTabToUrl,
  summaryWith,
  // #1544: der Loeschdialog einer Serienbuchung, als Programm gefahren.
  deleteEntry,
  deleteEntrySeries,
  subcategoryChoice,
  currentMonth,
  state,
  // #1228: Zustaendigen-Picker fuer test:people-pickers.
  responsiblePicker,
  responsibleFilterName,
  toggleResponsibleFilter,
  responsibleFilterLabel,
  // PR #1200 Review Runde 3, Nice-to-have 1: der bisherige Verdrahtungstest
  // las `updateTabs()` als QUELLTEXT (Regex auf den Funktionskoerper) - ein
  // `if (false) syncCurrentButton();` im echten Render-Pfad blieb gruen,
  // solange der String noch irgendwo im Funktionskoerper stand. Dieser
  // Wrapper laesst den TATSAECHLICHEN Render-Pfad laufen (mit einem
  // uebergebenen Test-Container statt des Modul-internen `_container`),
  // damit der Test die echte Verdrahtung prueft, nicht ihre Textform.
  updateTabsForTest(container: HTMLElement) {
    budgetMod._container = container;
    updateTabs();
  },
  // #1265 P7: die Nur-lesen-Regel ist eine Aussage ueber genau dieses Markup
  // und ueber die Riegel davor - gemessen in test:budget-readonly-ui.
  readOnly,
  READ_SAFE_ACTIONS,
  WRITE_HOOKS,
  readOnlyLatch,
  renderEntries,
  // R17/E4: die Liste der Uebersicht als "Geplant" und "Gebucht".
  splitLedger, ledgerSections, togglePlanned, PLANNED_PREVIEW_ROWS,
  renderAccountsPage,
  // #3320: Konten nach Typ gruppieren, als reine Rechnung.
  groupAccountsByType,
  renderLoansPage,
  renderLoanCard,
  // #1631: Faelligkeitstag - das Datum der Karte und das, was "Als bezahlt
  // markieren" wirklich schickt, als Programm.
  loanNextDueLabel,
  loanPaymentDate,
  markLoanPayment,
  saveLoanFromPanel,
  // R15 A5 P1-1: der Titelknopf oeffnet den Bericht - gemessen als Programm.
  wireLoanCards,
  renderLoanPaymentEntry,
  loanRowTitle,
  renderLoanTransactions,
  // Die Leseansichten (#1265 P7): die Zeilen als reine Funktionen, und der
  // Einstieg, dessen Aussage KEIN Markup ist - welche Optionen er
  // `openDetailView` uebergibt, sieht nur, wer sie ihm abnimmt.
  entryReadSections,
  openBudgetModal,
  loanReportDetails,
  // Der Darlehens-Dialog selbst - nur, damit die Suite misst, dass jeder Wert,
  // den er mit Schreibrecht zeigt, im Bericht steht (P6-Muster).
  openLoanModal,
  openAccountModal,
  // #1997: das Buchen einer vorgemerkten Buchung, bis in seinen Speichern-Weg.
  openConfirmBookingModal,
  // renderBody() schreibt in den Seitencontainer statt Markup zurueckzugeben;
  // derselbe Griff wie updateTabsForTest oben laesst den ECHTEN Render-Pfad
  // des Buchungs-Tabs laufen, statt seinen Quelltext zu lesen.
  // #1781: Laden und Blaettern als Programm, mit gesteuerten Antworten.
  loadMonth,
  loadAccounts,
  stepPeriod,
  jumpToCurrentPeriod,
  changeTab,
  renderBodyForTest(container: HTMLElement) {
    budgetMod._container = container;
    renderBody();
  },
  // Re-Critique 2026-09-27 (M4): die beiden Aufklapper der mobilen Kopfzeile
  // gegen einen Test-Container - beide Knoepfe des Diagramms muessen denselben
  // Zustand melden.
  toggleCategoryChartForTest(container: HTMLElement) {
    budgetMod._container = container;
    toggleCategoryChart();
  },
  // #1593: Kategorie-Filter - Aufschluesselung, Chip und Statuszeile als Programm.
  renderSubcategoryBreakdowns,
  budgetChip,
  ledgerStatusText,
  // #1593: "Filter leeren" und der Fokus danach gegen einen Test-Container.
  clearBudgetFiltersForTest(container: HTMLElement) {
    budgetMod._container = container;
    clearBudgetFilters();
  },
  budgetBodyClickForTest(container: HTMLElement, event: any) {
    budgetMod._container = container;
    onBudgetBodyClick(event, container.querySelector('#budget-body'));
  },
  toggleCategoryFilterForTest(container: HTMLElement, category: any) {
    budgetMod._container = container;
    toggleCategoryFilter(category);
  },
  toggleSubcategoryFilterForTest(container: HTMLElement, category: any, key: any) {
    budgetMod._container = container;
    toggleSubcategoryFilter(category, key);
  },
  // #1593: Monatswechsel behaelt den Filter.
  loadMonthForTest: loadMonth,
  focusFilterResultForTest(container: HTMLElement, options: any) {
    budgetMod._container = container;
    focusFilterResult(options);
  },
  toggleBalanceDetailsForTest(container: HTMLElement) {
    budgetMod._container = container;
    toggleBalanceDetails();
  },
};

/**
 * The suites hand the door stand-ins - fake containers, half entries - as they
 * did while the page was untyped. So the door takes any arguments but keeps
 * what a function returns, and the fields of `state` stay open.
 */
type LooseState<T> = { [K in keyof T]: T[K] extends readonly unknown[] ? any[] : any };
type LooseDoor<T> = {
  [K in keyof T]: K extends 'state' ? LooseState<T[K]>
    : T[K] extends (...args: any[]) => infer R ? (...args: any[]) => R
    : T[K] extends string | number | boolean ? T[K] : any;
};

export const __test: LooseDoor<typeof testDoor> = testDoor;
