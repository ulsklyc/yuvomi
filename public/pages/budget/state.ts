/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import type { BudgetPageState, BudgetModuleState, BudgetHooks } from './types.ts';
import { todayKey } from '/shared/date.ts';
import { createLatestResponseApplier } from '/utils/document-folder-delete.ts';

// --------------------------------------------------------
// State
// --------------------------------------------------------

export const state: BudgetPageState = {
  month:       '',   // YYYY-MM
  entries:     [],
  // Fehlerobjekt des letzten Monats-Ladeversuchs, oder null. Nicht `true`:
  // `mountLoadError` liest daraus den Statuscode.
  loadError:   null,
  summary:     null,
  prevSummary: null, // Vormonat für Monatsvergleich
  loans:       { loans: [], summary: { active_count: 0, remaining_amount: 0, remaining_installments: 0 } },
  accounts:    [],
  netWorth:    0,
  // Naeherung und Teilsummen des Nettovermoegens bei Konten in mehreren
  // Waehrungen (#2302, netWorthSummary in server/routes/budget/helpers.js).
  netWorthInfo: { approx: false, ratesAt: null, byCurrency: [] },
  accountFilterId: null,      // aktiver Konto-Filter für die Transaktionsliste (Drilldown)
  accountFilterFrom: null,    // 'accounts': der Auszug kam aus dem Leseblatt eines Kontos (S10-F3)
  accountsShowArchived: false,
  groupAccountsByType: false, // Konten nach Typ gruppieren (#3320), Geraeteschalter
  categoryFilter: null,       // active category filter
  subcategoryFilter: null,    // { category, key } or null
  activeTab:   'budget',
  loanFilterId: null,
  loanStatusFilter: 'active',
  loanSort: null,              // 'start' | 'rate' | 'balance'; null = noch nicht gelesen (loanSort())
  ledgerSort: null,            // 'date' | 'amount'; null = noch nicht gelesen (ledgerSort())
  currency:    'EUR',
  budgetMonthStart: 1,        // day the budget month starts on (#2063)
  budgetMode:  'shared',      // 'shared' (Altverhalten) | 'personal' (#476/#505)
  members:     [],            // Haushaltsmitglieder fuer den Zustaendigen-Picker (#1057)
  responsibleFilterId: null,  // aktiver Zustaendigen-Filter der Liste (#1057)
  groupByResponsible: false,  // Liste nach Zustaendigem gruppieren (#1057)
  groupByDay: false,          // "Gebucht" nach Tagen (#1889); nie zugleich mit dem darueber
  scope:       'mine',        // Ansichts-Filter im personal-Modus: 'mine' | 'household'
  expensesOnly: false,        // Anzeige „Nur Ausgaben" (#504): Einnahmen+Saldo ausblenden
  categoriesExpanded: false,  // Kategorie-Diagramm einspaltig ganz aufgeklappt (sonst Top 3)
  plannedExpandedMonth: null, // Monat, in dem "Geplant" ganz aufgeklappt ist (sonst die naechsten 3); gilt nur fuer DIESEN Monat
  balanceExpanded: false,     // mobil: Bilanz-Karten unter der Kopfzeile aufgeklappt (balanceGlance)
  loanPaymentsExpanded: false, // Raten: alle statt der letzten sechs (renderLoanTransactions)
  meta:        { expenseCategories: [], incomeCategories: [], subcategories: {} },
  metaError:   null,
  // Zeitachse der Berichte: dieselbe Kopfleiste wie der Monat, nur mit
  // umschaltbarer Auflösung. Der Anker lebt hier statt in budget/stats.ts, damit
  // beide Enden beim Tabwechsel aneinander angeglichen werden können.
  range:        'month',      // 'week' | 'month' | 'year'
  reportAnchor: todayKey(),
  reportPeriod: '',           // vom Server gemeldeter Zeitraum (nur für 'week' im Label)
  // Rohe Grenzen desselben Zeitraums (YYYY-MM-DD), fuer Containment-Pruefungen
  // (reportShowsToday()) - reportPeriod ist bereits lokalisiert formatiert und
  // nicht mehr vergleichbar.
  reportRangeFrom: null,
  reportRangeTo:   null,
  // Suche im Hauptbuch (C6): die Anfrage und ihre Treffer aus ALLEN Monaten.
  // `ledgerResults` ist null, solange nicht gesucht wird.
  ledgerQuery:     '',
  ledgerResults:   null,
  ledgerTruncated: false,
  ledgerError:     null,
};
/* DIE LETZTE ANFRAGE GEWINNT, NICHT DIE LETZTE ANTWORT (#1781). `state.month`
 * ist der GEZEIGTE Monat und wechselt erst, wenn seine vier Abrufe da sind.
 * Solange stand nirgends, wohin die Seite unterwegs ist: zwei schnelle Klicks
 * auf "weiter" rechneten beide vom gezeigten Monat und kamen einen weit, und
 * von zwei laufenden Ladungen blieb stehen, was zuletzt ANTWORTETE.
 *
 * Deshalb zwei Dinge. Jede Ladung laeuft ueber denselben Helfer wie die
 * Dokumente (createLatestResponseApplier): eine ueberholte schreibt nichts,
 * auch ihren Fehler nicht. Und `_monthInFlight` nennt den Monat der juengsten
 * LAUFENDEN Ladung - der Merker gehoert der Anfrage und faellt mit genau ihr
 * (Erfolg, Fehler oder ueberholt), nie mit einer fremden. */
export const applyLatestMonth = createLatestResponseApplier();

// --------------------------------------------------------
// Modul-Zustand: die Variablen, die die Teile neu setzen
// --------------------------------------------------------

/** Die frueheren Modul-`let`s von budget.js, als Felder EINES Objekts: ein Import ist nur lesbar. */
export const budgetMod: BudgetModuleState = {
  _ledgerSeq: 0,    // nur die juengste Suchantwort darf die Liste setzen
  _monthInFlight: null,
  _container: null,
  _user: null,
  _tablist: null,   // wireTablist-Handle: erlaubt programmatische Tab-Wechsel (sync)
  _scopeTablist: null,
  _asideFit: null,  // ResizeObserver der Uebersicht-Seitenleiste (watchAsideFit)
  _headFit: null,   // ResizeObserver des Kopfs: Stepper in eigener Zeile (watchHeadFit)
};

/** Die Aufrufe aus einem tieferen Teil hinauf in einen hoeheren (budget/index.ts setzt sie). */
export const budgetHooks: BudgetHooks = {
  renderBody: null,
  openEntryReadView: null,
  syncPeriod: null,
};
