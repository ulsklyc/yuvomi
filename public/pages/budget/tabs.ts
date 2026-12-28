/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { state, budgetMod } from './state.ts';
import { beginModalOpen } from '/components/modal/index.ts';

// Fähigkeiten je Untertab — EINE Quelle für Monatsnavigation, Toolbar-„+" und FAB.
// Vorher lagen diese drei Entscheidungen in getrennten Ausschluss-Listen, was sich
// widersprochen hat (Monatslabel ohne Pfeile auf „Darlehen", FAB ohne Toolbar-„+"
// auf „Berichte"). `month`: Monat ist der Bezugsrahmen des Tabs. `add`: es gibt
// eine sinnvolle Neu-Aktion (labelKey benennt sie für FAB und Toolbar-Button).
//
// `note` schließt die Lücke, die `month: false` hinterließ: der Kopf-Slot wird
// nie geleert, sondern umgeschrieben. Vorher verschwand der Zeitbezug auf fünf
// von sieben Tabs wortlos, und der Nutzer musste raten, ob der zuletzt gewählte
// Monat noch gilt (Critique 2026-07-30, P1).
//
// `range` erlaubt dem Tab, die Auflösung des Kopf-Steppers umzuschalten
// (Woche|Monat|Jahr). Die Berichte hatten dafür einen ZWEITEN Zeitraumwähler an
// anderer Position, in anderem Format und mit eigenem, nicht synchronisiertem
// Anker: Budget auf März gestellt, Wechsel auf Berichte zeigte Juli.
interface TabCaps {
  month: boolean;
  add?: string | null;
  label?: string;
  note?: string;
  range?: boolean;
}
export const TAB_CAPS: Record<string, TabCaps> = {
  'budget':         { month: true,  add: 'budget.newEntryFabLabel', label: 'newLabel.budget' },
  'plan':           { month: true,  add: 'budget.planAddBudget',                                label: 'newLabel.budgetPlan' },
  'accounts':       { month: false, note: 'budget.periodNoteAccounts',      add: 'budget.addAccount', label: 'newLabel.budgetAccount' },
  'subscriptions':  { month: false, note: 'budget.periodNoteSubscriptions', add: 'subscriptions.add', label: 'newLabel.subscriptions' },
  'loans':          { month: false, note: 'budget.periodNoteLoans',         add: 'budget.newLoan',    label: 'newLabel.budgetLoan' },
  'reports':        { month: true,  range: true, add: null },
  // EINE Neu-Aktion, und sie wohnt im Budget-Kopf wie auf jedem anderen Tab
  // (Critique 2026-09-25). Bis dahin stand hier `add: null`, und die Unterseite
  // brachte einen eigenen Sekundaerknopf und einen eigenen FAB mit - der
  // schwebte am Desktop ueber „87,50 €", weil die geteilte Regel „wo ein
  // beschrifteter Kopfknopf steht, schwebt keiner" ihn nicht kannte. Jetzt ist
  // es derselbe Weg wie ueberall: der Budget-FAB, am Desktop in den Kopf
  // gedockt, oeffnet den Ausgaben-Dialog der Unterseite (openNewSplitExpense).
  // Im Archiv blendet syncAddAction() ihn aus - die Regel dafuer fragt die
  // Unterseite selbst (canAddSplitExpense).
  //
  // OHNE KOPFNOTIZ, als einziger Reiter ohne Stepper (#1775). Hier stand "Alle
  // Gruppen" - direkt ueber Kennzahlen, die seit R17 der GEWAEHLTEN Gruppe
  // gehoeren. Die Summe aller Gruppen traegt ihr Etikett in der Gruppenwahl
  // (split-expenses.js, renderGroupsTotal), die gewaehlte Gruppe ihre eigene
  // Ueberschrift; ein dritter Satz im Kopf koennte nur einem von beiden
  // widersprechen. Der Slot haelt seine Hoehe (budget.css, .budget-nav__month).
  'split-expenses': { month: false, add: 'splitExpenses.addExpense', label: 'newLabel.splitExpenses' },
};

/** Reiter aus `?tab=` - nur einer, den es gibt (TAB_CAPS ist die Liste). */
export function tabFromQuery(search: string) {
  const tab = new URLSearchParams(search || '').get('tab');
  return tab && Object.hasOwn(TAB_CAPS, tab) ? tab : null;
}

/* DER REITER STEHT IN DER ADRESSE (Re-Critique 2026-09-27, A5 P2-1).
 * `?tab=` wurde nur gelesen: wer auf Aufteilung wechselte und neu lud, stand
 * wieder in der Uebersicht, und wer ueber `?tab=subscriptions` kam und auf
 * Darlehen wechselte, hatte eine Adresse, die einen anderen Reiter nannte.
 * Jetzt schreibt der Wechsel `?tab=` - per replaceState, denn ein Reiter ist
 * kein Ort, zu dem "Zurueck" einzeln fuehren soll. `path` im State, weil der
 * Router ihn bei popstate liest (shell/router/global-events.ts). Fremde Parameter (`group` aus dem
 * Dashboard-Sprung) bleiben stehen. */
export function tabSearch(search: string, tab: string) {
  const params = new URLSearchParams(search || '');
  params.set('tab', tab);
  return `?${params.toString()}`;
}

export function writeTabToUrl(tab: string) {
  const loc = globalThis.location;
  const hist = globalThis.history;
  if (!loc || typeof hist?.replaceState !== 'function') return;
  const search = tabSearch(loc.search, tab);
  if (search === loc.search) return;
  const path = `${loc.pathname}${search}${loc.hash || ''}`;
  hist.replaceState({ ...(hist.state ?? {}), path }, '', path);
  // EIN NEUER REITER IST EIN NEUER WUNSCH (Codex an #3349): ein Dialog, der noch
  // auf seine Antwort wartet (beginModalOpen), ginge sonst ueber dem Reiter auf,
  // zu dem der Nutzer gewechselt ist. replaceState meldet der Router nicht.
  // Der neue Wunsch beendet nur wartende Oeffnungen, keinen offenen Dialog.
  beginModalOpen();
}

/** The ledger shows hits out of every month: no month to step through, none to sum up (#1505). */
export function searchingLedger(): boolean {
  return state.activeTab === 'budget' && state.ledgerQuery !== '' && state.ledgerResults !== null && !state.ledgerError;
}

export function tabCaps() {
  if (budgetMod._user?.access_scope === 'split_guest') return TAB_CAPS['split-expenses'];
  if (searchingLedger()) return { ...TAB_CAPS.budget, month: false, note: 'budget.periodNoteSearch' };
  return TAB_CAPS[state.activeTab] ?? TAB_CAPS.budget;
}
