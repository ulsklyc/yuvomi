/**
 * The page shell: wiring, the full redraw and the status filter.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { wirePageSearch } from '/utils/page-search.ts';
import { wireTablist } from '/utils/tablist.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { findPageFab } from '/utils/fab.ts';
import { state, splitState } from './state.ts';
import { isArchivedView, readOnly } from './common.ts';
import { loadGroupData, loadGroups } from './data.ts';
import { openGroupModal } from './dialogs/group.ts';
import { openExpenseModal } from './dialogs/expense.ts';
import { renderSummary } from './views/summary.ts';
import { renderGroups, syncGroupSwitch } from './views/groups.ts';
import { renderMain } from './views/main.ts';
import type { GroupStatus } from './types.ts';

export function bindShell() {
  splitState._container!.querySelector('[data-action="add-group"]')?.addEventListener('click', () => openGroupModal());
  splitState._container!.querySelector('#split-add-expense')?.addEventListener('click', () => openExpenseModal());
  findPageFab('split-fab')?.addEventListener('click', () => openExpenseModal());
  // 250ms wie vorher: die Suche laedt die Gruppen vom Server neu.
  splitState._groupSearch = wirePageSearch(splitState._container!, {
    id: 'split-group-search',
    delay: 250,
    onQuery: async (value) => {
      state.query = value.trim();
      await loadGroups();
      await loadGroupData();
      renderAll();
    },
  });
  splitState._statusTablist = wireTablist(splitState._container!.querySelector('#split-status-filter'), {
    activeId: state.groupStatus,
    activeClass: 'is-active',
    mode: 'select',
    onChange: async (id) => {
      state.groupStatus = id as GroupStatus;
      state.activeGroupId = null;
      await loadGroups();
      await loadGroupData();
      renderAll();
    },
  });
  // Gleitende Auswahl-Kapsel wie jede Segmentleiste (Kanon, Runde 7 D8).
  const statusBar = splitState._container!.querySelector<HTMLElement>('#split-status-filter');
  if (statusBar) attachSegmentIndicator(statusBar);
  splitState._container!.querySelector('#split-group-switch')?.addEventListener('click', () => {
    splitState._groupPickerOpen = !splitState._groupPickerOpen;
    syncGroupSwitch();
  });
  splitState._container!.querySelector('#split-groups')?.addEventListener('click', async (e) => {
    const btn = (e.target as Element).closest<HTMLElement>('[data-group-id]');
    const groupId = Number(btn?.dataset.groupId);
    // A list that has just been replaced is still on screen: a group that is gone from it opens nothing.
    if (!state.groups.some((g) => g.id === groupId)) return;
    state.activeGroupId = groupId;
    // Gewaehlt ist gewaehlt: die Zeile klappt wieder zu, die Ausgaben stehen.
    splitState._groupPickerOpen = false;
    await loadGroupData();
    renderAll();
  });
}

export function renderAll({ motion = false } = {}) {
  renderStatusFilter();
  renderSummary();
  renderGroups();
  renderMain({ motion });
  if (window.lucide) lucide.createIcons({ el: splitState._container });
}

/**
 * Statusfilter spiegeln + Anlegen-Aktionen im Archiv stilllegen: eine neue
 * Ausgabe würde dort in eine archivierte Gruppe laufen.
 */
function renderStatusFilter() {
  // Zustand über die geteilte Verhaltensschicht spiegeln (sync löst kein
  // onChange aus) statt Klassen und ARIA von Hand nachzuziehen.
  splitState._statusTablist?.sync!(state.groupStatus);
  const addExpense = splitState._container!.querySelector<HTMLElement>('#split-add-expense');
  if (addExpense) addExpense.hidden = isArchivedView();
  const fab = findPageFab('split-fab');
  if (fab) fab.hidden = isArchivedView();
  splitState._onAddableChange?.();
}

/**
 * Darf der Budget-Kopf gerade „Ausgabe hinzufuegen" anbieten? Nicht bei
 * `budget: read` und nicht im Archiv - eine neue Ausgabe liefe dort in eine
 * archivierte Gruppe. Dieselbe Regel, die den eigenstaendigen Knopf und FAB
 * oben ausblendet; budget.js fragt sie, statt sie nachzubauen.
 */
export function canAddSplitExpense() {
  return !readOnly() && !isArchivedView();
}

/** Der Anlegen-Weg aus dem Budget-FAB (#fab-new-budget, am Desktop im Kopf). */
export function openNewSplitExpense() {
  if (!canAddSplitExpense()) return;
  openExpenseModal();
}
