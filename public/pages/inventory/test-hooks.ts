/**
 * The internals the tests reach (__test).
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { state, inventoryState } from './state.ts';
import { categoryLabel, itemCategoryLabel, categoryOptionsHtml, readOnly } from './common.ts';
import { syncCategoryFromAddress, categoryChips, visibleGroups, mdAddress } from './filters.ts';
import { renderItemRow } from './views/item-row.ts';
import { selectCategory, syncDetailTop, emptyInventoryState, removeItem } from './views/list.ts';
import { odometerChartMarkup } from './views/history.ts';
import { warrantyDetailValue, renderItemDetail, attachmentDetailEntries, trackedDateDetailEntries, trackedDatesDetailNode } from './views/detail-rows.ts';
import { openCompletionSheet } from './dialogs/completion.ts';
import { saveItem } from './dialogs/item-save.ts';
import { buildItemForm, openItemModal } from './dialogs/item-form.ts';
import { openItemDetail } from './views/detail.ts';
import { openLocationManager, openCategoryManager } from './dialogs/managers.ts';
import { inventoryToolsHtml } from './shell.ts';
import { revealDeepLinkedItem, onInventoryModeChange, openItemNarrow } from './deep-link.ts';

export const __test = {
  state,
  // R17 (E3): eine Liste, die Kategorie ist ein Filter mit Adresse.
  selectCategory,
  syncCategoryFromAddress,
  categoryChips,
  visibleGroups,
  warrantyDetailValue,
  mdAddress,
  renderItemRow,
  renderItemDetail,
  revealDeepLinkedItem,
  syncDetailTop,
  onInventoryModeChange,
  openItemNarrow,
  categoryLabel,
  itemCategoryLabel,
  categoryOptionsHtml,
  attachmentDetailEntries,
  buildItemForm,
  // #1265: Nur-lesen. Die Suite faehrt Markup und Handler, nicht den Quelltext.
  readOnly,
  emptyInventoryState,
  inventoryToolsHtml,
  trackedDateDetailEntries,
  trackedDatesDetailNode,
  openItemDetail,
  openItemModal,
  openCompletionSheet,
  openLocationManager,
  openCategoryManager,
  saveItem,
  removeItem,
  // Review R11: Kilometerstand-Trend auf der Zeitachse, auch am selben Tag.
  odometerChartMarkup,
  // #1909: die Fehlerwege laufen ueber eine angezeigte Seite.
  setContainerForTest(container) { inventoryState._container = container; },
};
