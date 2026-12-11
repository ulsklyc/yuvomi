/**
 * Setting, removing and resetting the filters and the sort.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { state, subsState, subsHooks } from './state.ts';
import type { SortKey } from './types.ts';
import { reload } from './data.ts';
import { SORT_OPTIONS } from './filters.ts';
import { syncToolsMenu } from './views/toolbar.ts';
import { syncFilterSheet } from './dialogs/filter-sheet.ts';

/**
 * Nimmt Suche und Filter weg, OHNE zu zeichnen - fuer einen Aufrufer, der
 * gleich danach in diesen Reiter wechselt und dort ein bestimmtes Abo
 * erwartet (die erwartete Abo-Zeile der Budgetliste, #1844). Der Zustand lebt
 * im Modul und ueberdauert den Reiterwechsel: mit einem Filter aus einem
 * frueheren Besuch fuehrte die Zeile auf eine Liste, in der ihr Abo fehlt.
 * Die Sortierung bleibt, sie nimmt nichts weg.
 */
export function clearSubscriptionFilters() {
  state.query = '';
  state.categoryId = '';
  state.paymentMethodId = '';
  state.status = 'all';
}

export async function resetFilters() {
  clearSubscriptionFilters();
  subsState.searchField?.clear!();
  syncFilterSheet();
  await reload();
}

export async function removeFilter(key: string | undefined) {
  if (key === 'category') state.categoryId = '';
  if (key === 'method') state.paymentMethodId = '';
  if (key === 'status') state.status = 'all';
  syncFilterSheet();
  await reload();
  // Der entfernte Chip ist weg - der Fokus faellt auf den naechsten Chip oder,
  // wenn keiner bleibt, zurueck auf den Filterknopf, nicht aufs Dokument.
  const next = subsState.container!.querySelector<HTMLElement>('#subscriptions-active-filters [data-remove-filter]')
    ?? subsState.container!.querySelector<HTMLElement>('#subscriptions-filters');
  next?.focus();
}

export function setSort(sort: SortKey) {
  if (!SORT_OPTIONS.some(([id]) => id === sort)) return;
  state.sort = sort;
  syncToolsMenu();
  subsHooks.renderContent();
}
