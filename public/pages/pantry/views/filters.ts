/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { draw, foreign } from '/utils/lit-draw.ts';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.ts';
import { openFilterSheet } from '/utils/filter-sheet.ts';
import { locationLabel } from '/utils/pantry-locations.ts';
import { matchesPantryFilter, pantryItemStatus } from '/utils/pantry-status.ts';
import { pantryMod, state, pendingProductDeletes } from '../state.ts';
import { hasFilter, matchesPlace, productKeyOf, productStock, shownBatches } from '../products.ts';

export const statusChips: Record<string, { key: string; icon: string }> = {
  expired: { key: 'pantry.filterExpired', icon: 'circle-alert' },
  soon: { key: 'pantry.filterSoon', icon: 'clock' },
  low: { key: 'pantry.filterLow', icon: 'package-open' },
};

export function selectFilter(key: string) {
  if (key === 'all') {
    state.filter = 'all';
    state.locationId = null;
  } else if (key in statusChips) {
    state.filter = state.filter === key ? 'all' : key;
  }
}

export function renderFilters(): { wasReset: boolean } {
  const bar = pantryMod._container?.querySelector<HTMLElement>('#pantry-filters');
  if (!bar) return { wasReset: false };

  const wasReset = typeof state.locationId === 'number' && !state.locations.some((loc) => loc.id === state.locationId);
  if (wasReset) state.locationId = null;

  const items = shownBatches();
  bar.hidden = !hasFilter() && !items.length && !state.products.some((p) => !pendingProductDeletes.has(p.id));
  const stock = productStock();
  const counts = filterCounts(items, stock);
  const selectedPlace = placeChips(items, stock).find((place) => place.selected);
  const focused = bar.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
  const focusedStatus = focused?.dataset.filter;

  const chips = [
    { id: 'all', label: t('pantry.filterAll'), icon: 'boxes', selected: !hasFilter(), count: null },
    ...Object.entries(statusChips).map(([id, { key, icon }]) => ({
      id, label: t(key), icon, selected: state.filter === id, count: counts[id],
    })),
  ];
  draw(bar, html`
    <div class="pantry-filter-group" role="group" aria-label="${t('pantry.statusLabel')}">
      ${chips.map((chip) => html`
        <button type="button" class="filter-chip filter-chip--sm${chip.selected ? ' filter-chip--active' : ''}"
                data-filter="${chip.id}" aria-pressed="${String(chip.selected)}">
          <i data-lucide="${chip.icon}" class="icon-md" aria-hidden="true"></i>
          <span>${chip.label}</span>
          ${chip.count == null ? nothing : html`<span class="filter-chip__count">${chip.count}</span>`}
        </button>`)}
    </div>
    <button type="button" id="pantry-location-filter" data-location-filter aria-haspopup="dialog"
            class="filter-chip filter-chip--sm pantry-location-filter${selectedPlace ? ' filter-chip--active' : ''}"
            aria-label="${t('pantry.locationLabel')}: ${selectedPlace?.label ?? t('pantry.allLocations')}">
      <i data-lucide="map-pin" class="icon-md" aria-hidden="true"></i>
      <span class="pantry-location-filter__label">${selectedPlace?.label ?? t('pantry.locations')}</span>
      <i data-lucide="sliders-horizontal" class="icon-md" aria-hidden="true"></i>
    </button>`);
  if (focusedStatus) bar.querySelector<HTMLElement>(`[data-filter="${focusedStatus}"]`)?.focus({ preventScroll: true });
  else if (focused) bar.querySelector<HTMLElement>('[data-location-filter]')?.focus({ preventScroll: true });
  return { wasReset };
}

export function openLocationFilter(redrawList: () => void) {
  const choices = [
    { value: null, label: t('pantry.allLocations'), selected: state.locationId == null, count: null },
    ...placeChips().map(({ value, label, selected, count }) => ({ value, label, selected, count })),
  ];
  const panel = openFilterSheet({
    title: t('pantry.locations'),
    groups: [{ heading: '', html: '<div class="pantry-location-options"></div>' }],
    resetLabel: null,
    anchor: () => pantryMod._container?.querySelector<HTMLElement>('[data-location-filter]') ?? null,
  });
  if (!panel) return;
  const options = panel.querySelector<HTMLElement>('.pantry-location-options');
  if (!options) return;
  panel.classList.add('pantry-location-sheet');

  const search = choices.length > 8 ? renderPageSearch({
    id: 'pantry-location-search',
    label: t('pantry.locations'),
    placeholder: t('nav.search'),
    clearLabel: t('common.searchClear'),
    className: 'pantry-location-search',
  }) : '';
  draw(options, html`
    ${foreign(search)}
    <div class="filter-panel__chips" role="group" aria-label="${t('pantry.locations')}">
      ${choices.map(({ value, label, selected, count }) => html`
        <button type="button" class="filter-chip filter-chip--sm${selected ? ' filter-chip--active' : ''}"
                data-filter="pantry-location" data-value="${value ?? 'all'}"
                aria-pressed="${String(selected)}" @click=${() => {
                  state.locationId = state.locationId === value ? null : value;
                  for (const button of options.querySelectorAll<HTMLButtonElement>('[data-value]')) {
                    const active = button.dataset.value === String(state.locationId ?? 'all');
                    button.classList.toggle('filter-chip--active', active);
                    button.setAttribute('aria-pressed', String(active));
                  }
                  renderFilters();
                  redrawList();
                }}>${label}${count == null ? nothing : ` (${count})`}</button>`)}
    </div>
    <p class="pantry-location-no-results" role="status" hidden>${t('common.searchNoResultsTitle')}</p>`);
  if (!search) return;
  const normalize = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();
  const buttons = options.querySelectorAll<HTMLButtonElement>('[data-value]');
  const empty = options.querySelector<HTMLElement>('.pantry-location-no-results')!;
  wirePageSearch(options, {
    id: 'pantry-location-search',
    delay: 0,
    onQuery: (query) => {
      const term = normalize(query.trim());
      let visible = false;
      for (const button of buttons) {
        button.hidden = !normalize(button.textContent ?? '').includes(term);
        visible ||= !button.hidden;
      }
      empty.hidden = visible;
    },
  });
}

/** Predict results at each location: batches for expiry, distinct products for low stock. */
export function placeChips(items = shownBatches(), stock = productStock()) {
  const matches = new Map<number | 'none', Set<number | string>>();
  for (const item of items) {
    if (!matchesPantryFilter(item, state.filter, state.todayKey, stock)) continue;
    const location = item.location_id ?? 'none';
    const keys = matches.get(location) ?? new Set<number | string>();
    keys.add(state.filter === 'low' ? productKeyOf(item) : item.id);
    matches.set(location, keys);
  }
  return [...state.locations, { id: 'none' as const, name: null }].map(({ id, name }) => ({
    id: `place:${id}`,
    value: id,
    label: name == null ? t('pantry.unlocated') : locationLabel(name),
    count: matches.get(id)?.size ?? 0,
    selected: id === state.locationId,
  }));
}

export function filterCounts(items = shownBatches(), stock = productStock()): Record<string, number> {
  const counts = { expired: 0, soon: 0, low: 0 };
  const atPlace = new Set<string>();
  for (const item of items) {
    if (!matchesPlace(item)) continue;
    const { expiry } = pantryItemStatus(item, state.todayKey);
    if (expiry) counts[expiry]++;
    atPlace.add(productKeyOf(item));
  }
  for (const entry of stock.values()) {
    if ((entry.id != null && pendingProductDeletes.has(Number(entry.id))) || (!entry.low && !entry.out)) continue;
    if (state.locationId == null || atPlace.has(entry.key)) counts.low++;
  }
  return counts;
}
