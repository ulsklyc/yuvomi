/**
 * The filter and sort choices and which of them are active.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { t } from '/i18n.js';
import { state } from './state.ts';
import { categoryLabel, paymentMethodLabel } from './common.ts';

// Die drei Filter, die WEGNEHMEN, was man sieht. Die Sortierung gehoert nicht
// dazu (sie ordnet nur) und steht deshalb im Werkzeug-Menue, nicht im Blatt
// und nicht in der Chip-Zeile - dieselbe Trennung wie in den Dokumenten.
export const STATUS_OPTIONS = [
  ['all', 'common.all'],
  ['active', 'subscriptions.statusActive'],
  ['paused', 'subscriptions.statusDisabled'],
  ['completed', 'subscriptions.completed'],
];
export const SORT_OPTIONS = [
  ['due', 'subscriptions.sortDue'],
  ['cost-desc', 'subscriptions.sortCostDesc'],
  ['cost-asc', 'subscriptions.sortCostAsc'],
  ['name', 'subscriptions.sortName'],
];

/** Die gerade aktiven Filter als { key, field, value } - Quelle fuer Zahl und Chips. */
export function activeFilters() {
  const out = [];
  if (state.categoryId) {
    const item = state.meta.categories.find((row) => String(row.id) === String(state.categoryId));
    out.push({ key: 'category', field: t('subscriptions.filterLabelCategory'), value: categoryLabel(item) });
  }
  if (state.paymentMethodId) {
    const item = state.meta.payment_methods.find((row) => String(row.id) === String(state.paymentMethodId));
    out.push({ key: 'method', field: t('subscriptions.filterLabelMethod'), value: paymentMethodLabel(item) });
  }
  if (state.status !== 'all') {
    const option = STATUS_OPTIONS.find(([id]) => id === state.status);
    out.push({ key: 'status', field: t('subscriptions.filterLabelStatus'), value: t(option?.[1] ?? 'common.all') });
  }
  return out;
}

// Filter plus Suche koennen gleichzeitig greifen - ohne Ausweg wirkt eine
// leere Liste wie „keine Abos" statt „nichts passt zum Filter". Die Sortierung
// zaehlt nicht: sie nimmt nichts weg und kann keine Liste leeren.
export function hasActiveFilters() {
  return Boolean(state.query) || activeFilters().length > 0;
}
