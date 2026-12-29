/**
 * Page: Inventory
 * Purpose: record what the household owns - location, category, purchase price, deadlines.
 *          Locations (two levels) and categories are managed through the same category manager
 *          component that budget uses for its categories and subcategories.
 *
 * Entry of the inventory page: render() and the internals the tests reach (__test). The parts are
 * ordered from the bottom up (a part imports only parts before it): types, state, common, data,
 * filters, views/list (rows, metrics, chips), views/history, views/detail-rows, the dialogs
 * (completion, booking-picker, tracked-dates, item-photo, item-save, item-form), views/detail,
 * dialogs/managers, shell, deep-link, this entry. The list calls the read view and the item form
 * through `inventoryHooks` (state.ts), which this entry installs.
 */

import { normalizeBudgetMonthStart } from '/shared/budget-period.ts';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { loadErrorSentence } from '/utils/friendly-error.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { mountMasterDetail } from '/utils/master-detail.ts';
import { showToast } from '/utils/toast-show.ts';
import { inventoryState, inventoryHooks, state } from './state.ts';
import { mayChangeItem, categoryLabel, itemCategoryLabel, categoryOptions, readOnly } from './common.ts';
import { loadLocations, loadCategories, loadItems } from './data.ts';
import { mdAddress, isShownCategory, categoryFromAddress, writeFilterAddress, syncCategoryFromAddress, categoryChips, visibleGroups } from './filters.ts';
import { renderList, updateAttentionBadge, renderItemRow, selectCategory, syncDetailTop, emptyInventoryState, removeItem } from './views/list.ts';
import { openItemModal, buildItemForm } from './dialogs/item-form.ts';
import { openItemDetail } from './views/detail.ts';
import { buildInventoryFrame, wireInventoryFrame, inventoryTools } from './shell.ts';
import { revealDeepLinkedItem, openItemNarrow, onInventoryModeChange } from './deep-link.ts';
import { odometerChart } from './views/history.ts';
import { warrantyDetailValue, renderItemDetail, attachmentDetailEntries, trackedDateDetailEntries, trackedDatesDetailNode } from './views/detail-rows.ts';
import { openCompletionSheet } from './dialogs/completion.ts';
import { saveItem } from './dialogs/item-save.ts';
import { openLocationManager, openCategoryManager } from './dialogs/managers.ts';

inventoryHooks.openItemDetail = openItemDetail;
inventoryHooks.openItemModal = openItemModal;

export async function render(container: HTMLElement, { signal, user }: { signal?: AbortSignal; user?: { id?: number } | null } = {}) {
  inventoryState._container = container;
  inventoryState._userId = user?.id ?? null;
  inventoryState._md = null;

  const frame = buildInventoryFrame();
  const { page, list, split } = frame;
  page.append(frame.toolbar, frame.filters, split, frame.fab);
  container.replaceChildren(page);

  if (window.lucide) window.lucide.createIcons({ el: container });

  installPopoverMenus(container);
  wireInventoryFrame(frame, signal);

  try {
    await Promise.all([
      loadLocations(),
      loadCategories(),
      loadItems(),
      api.get('/preferences').then((res: { data?: { currency?: string; budget_month_start?: number } }) => {
        inventoryState._householdCurrency = res.data?.currency ?? 'EUR';
        inventoryState._budgetMonthStart = normalizeBudgetMonthStart(res.data?.budget_month_start);
      }).catch(() => {}),
    ]);
    if (signal?.aborted) return;
    // Der Chip steht in der Adresse, nicht im Modulzustand vom letzten Besuch.
    if (isShownCategory(categoryFromAddress())) {
      state.activeCategory = categoryFromAddress();
    } else {
      if (categoryFromAddress()) writeFilterAddress({ category: null, open: new URLSearchParams(location.search).get('open') });
      state.activeCategory = null;
    }
    revealDeepLinkedItem(split);
    renderList();
    inventoryState._md = mountMasterDetail({
      root: split,
      signal,
      address: mdAddress,
      // `?open=` AUCH AM TELEFON (R22, aus S1): die globale Suche fuehrt mit
      // `/inventory?open=<id>` hierher, und unter der Schwelle stand dann nur
      // die Liste - der Treffer blieb zu. Wie in den Kontakten oeffnet der
      // Link jetzt das Leseblatt (openItemNarrow); Schliessen nimmt den
      // Parameter wieder aus der Adresse (Baustein, narrow 'sheet').
      deepLinkNarrow: true,
      renderDetail: (id: string, body: HTMLElement, ctx: { signal?: AbortSignal }) => {
        const item = state.items.find((i) => String(i.id) === id);
        if (!item) return false;
        return openItemDetail(item, { pane: body, signal: ctx.signal });
      },
      openNarrow: openItemNarrow,
      onEnter: (id: string) => {
        const item = state.items.find((i) => String(i.id) === id);
        if (item && mayChangeItem(item)) openItemModal('edit', item);
      },
      onModeChange: onInventoryModeChange,
    });
    signal?.addEventListener('abort', () => { inventoryState._md = null; }, { once: true });
    updateAttentionBadge();
  } catch (err) {
    showToast(loadErrorSentence(err) ?? t('common.errorGeneric'), 'danger');
    list.replaceChildren();
  }
}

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
  categoryOptions,
  attachmentDetailEntries,
  buildItemForm,
  // #1265: Nur-lesen. Die Suite faehrt Markup und Handler, nicht den Quelltext.
  readOnly,
  emptyInventoryState,
  inventoryTools,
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
  odometerChart,
  // #1909: die Fehlerwege laufen ueber eine angezeigte Seite.
  setContainerForTest(container: HTMLElement | null) { inventoryState._container = container; },
};
