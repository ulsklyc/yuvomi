/**
 * The data state of the split expenses page (`state`, the name the tests reach), the module
 * state that more than one part reads or writes (`splitState`), and the hooks through which a lower part reloads or draws a higher one.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import type { SplitModuleState, SplitPageState } from './types.ts';

export const state: SplitPageState = {
  meta: null,
  dashboard: null,
  groups: [],
  members: [],
  groupMembers: [],
  memberCandidates: [],
  activeGroupId: null,
  expenses: [],
  // Ausgabenliste seitenweise (#2108), wie der Verlauf: der Cursor der
  // naechsten Seite aus `pagination.next_cursor` (null = alles geladen), und zu
  // welcher Frage (Gruppe + Kategorie) die geladene Liste gehoert - nur bei
  // DERSELBEN bleibt ihre Tiefe beim Neuladen.
  expensesCursor: null,
  expensesKey: null,
  expensesLoadingMore: false,
  // Wiederkehrende Ausgaben der aktiven Gruppe (#1647), wie der Server sie
  // dieser Anfrage zeigt: samt `can_edit`, `blocked_reason` und - pausiert -
  // `missed_count` / `resume_date`.
  recurring: [],
  balances: { balances: [], simplified_debts: [] },
  activity: [],
  // Verlauf seitenweise (#1309): der Cursor der naechsten Seite, wie ihn der
  // Server in `pagination.next_cursor` liefert (null = alles geladen), und die
  // Gruppe, zu der `activity` gehoert - nur innerhalb DERSELBEN Gruppe bleibt
  // die geladene Tiefe bei einem Neuladen erhalten.
  activityCursor: null,
  activityGroupId: null,
  activityLoadingMore: false,
  query: '',
  // Der Kategoriefilter (R24, E12): ein Schluessel der Budget-Kategorien,
  // 'none' fuer "ohne Kategorie", '' fuer alle.
  category: '',
  // Die Ausgaben-Kategorien des Budgets ({ key, name }), aus /budget/meta.
  // Die Aufteilung fuehrt seit R24 dieselben (Migration 271).
  budgetCategories: [],
  budgetSubcategories: {},
  // Statusfilter der Gruppenliste (#574): 'archived' zeigt das Archiv
  // schreibgeschützt, inklusive Weg zurück über restoreGroup().
  groupStatus: 'active',
  user: null,
};

export const splitState: SplitModuleState = {
  _container: null,

  // Eingebettet (siehe render) sinkt die ganze Gliederung um eine Stufe: der Tab-Titel
  // ist <h2>, also Gruppenname <h3> und Karten <h4> - Budget > Split-Ausgaben > Gruppe
  // > Abschnitt (Nachtrag aus dem Review von #1148). Die Optik haengt an Klassen
  // (.split-group-name, .u-section-title), nicht am Tag.
  _embedded: false,

  /* UEBERGABE AUS DEM BUDGET (#1057).
   *
   * Eine Buchung mit Zustaendigen kann in die geteilten Ausgaben gereicht werden,
   * mit den Zustaendigen als Beteiligte. Das ist der Uebergang, den das Ticket
   * ausdruecklich statt einer Verschmelzung der beiden Funktionen wollte: das
   * Etikett im Budget bleibt eine Zuschreibung, die Forderung entsteht erst hier,
   * und der Nutzer bestaetigt sie im Dialog.
   *
   * DER DIALOG WIRD NICHT UEBERSPRUNGEN. Die Aufteilung, die Waehrung und die
   * Gruppe sind Entscheidungen, die das Budget nicht treffen kann - vorbefuellt
   * wird, was es weiss, den Rest sieht und bestaetigt die Person davor.
   */
  _pendingPrefill: null,

  _statusTablist: null,   // wireTablist-Handle des Statusfilters (sync ohne onChange)

  // Eingebettet meldet die Seite dem Budget-Kopf, wenn sich aendert, ob eine neue
  // Ausgabe gerade moeglich ist (Archiv an/aus) - der Kopfknopf gehoert budget.js.
  _onAddableChange: null,

  // Ebenso, wenn ein Schritt hier Buchungen im Budget angelegt oder entfernt hat
  // (Einnahme aus einer Zahlung, #3997): Monat und Salden gehoeren dem Budget.
  _onBudgetEntriesChange: null,

  // Die Gruppenwahl ist schmal EINE Zeile (R16): die aktive Gruppe als Kopf,
  // die Liste samt Suche, „+" und Aktiv/Archiviert klappt darunter auf. Der
  // Merker gilt nur fuer die schmale Bauart (split-expenses.css); breit steht
  // die Liste immer.
  _groupPickerOpen: false,

  _groupSearch: null,    // wirePageSearch-Handle der Gruppensuche (Zuruecksetzen aus dem Leerzustand)

  // Zaehlt jedes Laden der Gruppendaten. Eine Antwort, die zu einem aelteren
  // Stand gehoert (Gruppenwechsel, Neuladen nach einem Storno), wird verworfen
  // statt angehaengt - sonst landeten Eintraege der alten Gruppe unter der neuen.
  // Gilt fuer beide Listen mit "Mehr laden": Verlauf und Ausgaben (#2108).
  _activityGeneration: 0,

  // Ein zweiter Klick, waehrend der Umschalter unterwegs ist, tut nichts: die
  // Route ist ein Umschalter, zwei Aufrufe hintereinander hoeben sich auf.
  _recurringToggleBusy: false,
};

/** Functions of a higher part that a lower part calls; index.ts installs them. */
export const splitHooks: { renderAll: ((options?: { motion?: boolean }) => void) | null } = {
  renderAll: null,
};
