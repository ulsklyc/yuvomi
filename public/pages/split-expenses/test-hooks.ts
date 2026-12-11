/**
 * The internals the tests reach (__test).
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { state, splitState } from './state.ts';
import { groupTypeLabel, readOnly } from './common.ts';
import { recurringSplitValues } from './recurring-model.ts';
import { groupFromQuery, loadGroupData, loadInitial } from './data.ts';
import { reportSplitProblem, validateSplitForm } from './dialogs/split-form.ts';
import { updateGroupDefaults } from './dialogs/group-defaults.ts';
import { openGroupModal } from './dialogs/group.ts';
import { expenseReadSections, openExpenseModal } from './dialogs/expense.ts';
import { changedRecurringFields, openRecurringModal, readRecurringForm, recurringReadSections } from './dialogs/recurring.ts';
import { openSettlementModal } from './dialogs/settlement.ts';
import { openGuestModal, openMemberModal } from './dialogs/member.ts';
import { foldedDebt, ownGroupBalance, renderSummary } from './views/summary.ts';
import { groupsPanelHead, renderGroups } from './views/groups.ts';
import { renderBalances, renderCategoryTotals, renderMemberTotals } from './views/totals.ts';
import { loadMoreExpenses, onExpenseListClick, renderExpenses } from './views/expenses.ts';
import { renderCategoryFilter, setCategoryFilter } from './views/category-filter.ts';
import { onRecurringClick, renderRecurring, toggleRecurring } from './views/recurring.ts';
import { loadMoreActivity, onActivityClick, renderActivity } from './views/activity.ts';
import { groupMeta, groupToolsMenu, groupToolsTrigger, renderMain } from './views/main.ts';
import { bindShell, canAddSplitExpense } from './shell.ts';

/**
 * Messflaeche fuer die Nur-lesen-Regel (#1265 P7). `renderMain()` schreibt in
 * den Seitencontainer; der Griff laesst den echten Pfad laufen.
 */
export const __test = {
  readOnly, canAddSplitExpense, groupToolsMenu, renderExpenses, state, expenseReadSections, openExpenseModal, groupMeta, openGroupModal,
  renderActivity, onActivityClick, loadGroupData, loadMoreActivity, groupFromQuery,
  // Einstieg der Seite: leert ohne Gruppe die Salden (Review an #1767, test-split-activity-ui.js).
  loadInitial,
  // Ausgabenliste seitenweise (#2108, test-split-activity-ui.js).
  onExpenseListClick, loadMoreExpenses,
  // Summen und Kategorien (#1888, #1941, test-split-totals-ui.js).
  renderMemberTotals, renderCategoryTotals, renderCategoryFilter, setCategoryFilter, readRecurringForm,
  // Betragseingabe (#1607): Formularpruefung und die beiden Speicherwege
  // (test-split-amount-input.js).
  validateSplitForm, updateGroupDefaults, openSettlementModal,
  // Wiederkehrende Ausgaben (#1647, test-split-recurring-ui.js).
  renderRecurring, onRecurringClick, toggleRecurring, openRecurringModal, recurringReadSections, recurringSplitValues, changedRecurringFields,
  renderMainForTest(container: HTMLElement) { splitState._container = container; renderMain(); },
  renderGroupsForTest(container: HTMLElement) { splitState._container = container; renderGroups(); },
  bindShellForTest(container: HTMLElement) { splitState._container = container; bindShell(); splitState._statusTablist = null; },
  // #2119: der Kopf der Gruppenliste als echtes Markup (test-split-recurring-ui.js).
  groupsPanelHead,
  // R10 L11: die Gruppenzahl steht am Kopf der Liste (test-split-activity-ui.js).
  renderSummaryForTest(container: HTMLElement) { splitState._container = container; renderSummary(); },
  // R17/E5: der eigene Saldo der gewaehlten Gruppe und die Summe aller Gruppen.
  ownGroupBalance, groupToolsTrigger,
  // R24 (Critique G4): eine Saldo-Aussage mit Namen, Leseblatt (E1), Absenden
  // ohne gesperrten Primaerknopf (test-split-totals-ui.js).
  foldedDebt, renderBalances, reportSplitProblem,
  // R22 D9: der Typ einer Gruppe faellt weg, wo er ihren Namen wiederholt.
  groupTypeLabel,
  // #1997: Mitglied und Gast speichern schliessen nur ihren eigenen Dialog
  // (test-split-amount-input.js).
  openMemberModal, openGuestModal,
  setContainerForTest(container: HTMLElement) { splitState._container = container; },
};
