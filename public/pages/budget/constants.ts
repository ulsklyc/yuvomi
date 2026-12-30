/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */



// --------------------------------------------------------
// Konstanten
// --------------------------------------------------------

// Anzeige-Präferenz „Nur Ausgaben" (#504): blendet die Einnahmen- und die Saldo-Karte
// aus, damit reines Ausgaben-Tracking nicht als roter Minus-Saldo missverstanden wird.
// Reine Client-Ansicht (kein Server-Pref), analog zu documents-view/Kalender-Layern.
export const EXPENSES_ONLY_KEY = 'yuvomi-budget-expenses-only';
// Geraeteweit wie die Ausgaben-Ansicht daneben: ob die Liste nach Zustaendigen
// gruppiert erscheint, ist eine Frage des Schirms, nicht des Haushalts (#1057).
export const GROUP_RESPONSIBLE_KEY = 'yuvomi:budget:group-responsible';
// Nach Tagen (#1889), ebenso je Geraet. Nur eine der beiden Gruppierungen gilt.
export const GROUP_DAY_KEY = 'yuvomi:budget:group-day';
// Geraeteweit wie die beiden Ansichten darueber: in welcher Reihenfolge die
// Darlehen stehen, ist eine Frage des Lesens, kein Datum des Haushalts (#1706).
export const LOAN_SORT_KEY = 'yuvomi:budget:loan-sort';
export const LEDGER_SORT_KEY = 'yuvomi:budget:ledger-sort';
// Accounts grouped by type (#3320), one switch for the Accounts tab and the
// ledger account filter, off by default, remembered per browser.
export const GROUP_ACCOUNT_TYPE_KEY = 'yuvomi:budget:group-account-type';
