/**
 * The internals the tests reach (__test).
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { state, subsState } from './state.ts';
import { READ_SAFE_ACTIONS, readOnly } from './common.ts';
import { dueLabel } from './dates.ts';
import { reload } from './data.ts';
import { activeFilters } from './filters.ts';
import { toolsMenuHtml } from './views/toolbar.ts';
import { openFilterSheet } from './dialogs/filter-sheet.ts';
import { deleteSubscription, renewSubscription } from './actions.ts';
import { renderOverBudgetNote, renderSummary } from './views/summary.ts';
import { renderAreaChart, renderBreakdown } from './views/analytics.ts';
import { renderCard, renderEmpty } from './views/card.ts';
import { openLogoPickerModal } from './dialogs/logo-picker.ts';
import { saveSubscription } from './dialogs/subscription-save.ts';
import { openSubscriptionReadView, subscriptionReadSections } from './dialogs/read-view.ts';
import { openSubscriptionModal } from './dialogs/subscription.ts';
import { amountInput, openSettingsModal } from './dialogs/settings.ts';
import { metadataRows, persistMetaOrder } from './dialogs/metadata-rows.ts';
import { openMetadataModal } from './dialogs/metadata.ts';

/**
 * Messflaeche fuer die Nur-lesen-Regel (#1265 P7): Karten- und Leerzustands-
 * Renderer sind reine Funktionen ueber `state`.
 */
export const __test = {
  readOnly, READ_SAFE_ACTIONS, renderCard, renderEmpty, renderSummary, renderOverBudgetNote, state, toolsMenuHtml, activeFilters,
  renderBreakdown, renderAreaChart,
  subscriptionReadSections, openSubscriptionModal, saveSubscription,
  // R24 E1: der Tipp auf ein Abo oeffnet das Leseblatt (test-budget-readonly-ui.js).
  openSubscriptionReadView,
  // #1909: die Fehlerwege der Seite (test:subscriptions-errors).
  reload, renewSubscription, deleteSubscription, openSettingsModal, openMetadataModal, openLogoPickerModal,
  // #3052: das Filterblatt schreibt genau seine drei Felder.
  openFilterSheet,
  // #2152: die Zeilen des Verwalten-Dialogs (test:manager-endzone).
  metadataRows, persistMetaOrder,
  dueLabel,
  // Phase 4, 2c: the twin of amountInputAttrs() (utils/amount-field.js), held by a parity test.
  amountInput,
  // Eine neue Instanz der Seite, wie ein render() sie anlegt.
  setContainerForTest: (target: HTMLElement) => { subsState.container = target; subsState.pageGeneration += 1; },
};
