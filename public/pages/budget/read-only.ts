/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { isNavModuleReadOnly } from '/permissions.ts';

// --------------------------------------------------------
// Nur-lesen (#467, #1265 P7)
// --------------------------------------------------------

/**
 * Darf dieser Nutzer im Budget schreiben?
 *
 * Die VERBINDLICHE Sperre liegt am Server; dies ist die ehrliche
 * UI-Entsprechung. Ohne sie zeichneten Buchungen, Konten und Darlehen jeden
 * Schreibweg auch bei `budget: read` - Loeschen, Verbuchen, Bearbeiten,
 * Rate buchen, Kategorien verwalten -, und jeder endete am 403.
 *
 * `budget` ist der Modulname, den die Rechte wirklich fuehren
 * (server/permissions.js), anders als `birthdays` in P1. Er deckt auch
 * `/split-expenses` (server/scopes.js). Abos, Geteilte Ausgaben und der Plan
 * sind eigene Dateien mit eigenem Markup; jede fragt dasselbe Modul selbst,
 * dieser Teil regelt, was `budget.js` zeichnet.
 *
 * Als Funktion, nicht als Konstante: ein Rechtewechsel kommt ohne Reload an.
 */
export function readOnly() {
  return isNavModuleReadOnly('budget');
}

// Jede `data-action` dieser Seite, die NICHT schreibt. Eine Positivliste,
// damit eine morgen ergaenzte Schreib-Aktion standardmaessig gesperrt ist.
export const READ_SAFE_ACTIONS = new Set(['loan-filter', 'toggle-planned', 'toggle-loan-payments']);

// Die schreibenden Bedienhaken OHNE `data-action` - Konten, Leerzustaende und
// der Kategorie-Verwalter sind einzeln verdrahtet, nicht ueber einen Verteiler.
export const WRITE_HOOKS = [
  '[data-edit]', '#budget-add-account-empty',
  '#budget-empty-loan', '#budget-manage-categories', '#budget-import-csv', '#empty-cta-budget',
].join(', ');

// Abos und Geteilte Ausgaben sind eingebettete Seiten mit eigenem Markup und
// eigenen Aktionsnamen (`data-action="edit"` in subscriptions.js) - und mit
// ihrer eigenen Nur-lesen-Regel. Dieser Riegel deutete ihre Namen nach der
// Liste oben, und eine Aenderung an einer der beiden Listen verschoebe still,
// was auf der anderen Seite gesperrt ist. Er bleibt deshalb draussen.
const EMBEDDED_PANELS = '#budget-subscriptions-panel, #budget-split-expenses-panel';

/**
 * Der zweite Riegel hinter dem Markup, in der ERFASSUNGSPHASE am Panel: ein
 * Knoten aus einem aelteren Render verliert hier seine Wirkung, bevor der
 * Listener am Knopf selbst laeuft. Dieselbe Bauart wie `readOnlyLatch()` in
 * health.js, weil diese Seite ihre Knoepfe ebenfalls einzeln verdrahtet.
 */
export function readOnlyLatch(e: Event) {
  if (!readOnly()) return;
  if ((e.target as Element).closest(EMBEDDED_PANELS)) return;
  const action = (e.target as Element).closest<HTMLElement>('[data-action]');
  const schreibt = action
    ? !READ_SAFE_ACTIONS.has(action.dataset.action!)
    : Boolean((e.target as Element).closest(WRITE_HOOKS));
  if (!schreibt) return;
  e.preventDefault();
  e.stopPropagation();
}
