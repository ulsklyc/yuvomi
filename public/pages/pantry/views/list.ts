/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { elementsOf, type Markup } from '/utils/lit-draw.ts';
// Alias, weil dieses Modul selbst eine `emptyStateEl()`-Funktion hat, die den
// Renderer mit den Vorrats-Texten füllt.
import { emptyStateEl as emptyStateComponentEl, searchEmptyEl } from '/utils/empty-state.ts';
import { redrawList } from '/utils/list-motion.ts';
import { locationLabel } from '/utils/pantry-locations.ts';
import { pantryMod, pendingProductDeletes, state } from '../state.ts';
import { formatQuantity, withIntent } from '../format.ts';
import { productStock, hasFilter, presentItems, visibleItems, flatItems, batchesByProduct, productSections, lowProducts, similarNamesOnly } from '../products.ts';
import { readOnly, PANTRY_ROW, announce } from '../common.ts';
import { renderFilters, selectFilter, statusChips } from './filters.ts';
import { rowOptions, rowMarkup } from './row.ts';
import { productMarkup } from './product.ts';
import { renderBulkBar } from './bulk-bar.ts';
import { openItemModal } from '../dialogs/item.ts';
import { wirePantrySwipe } from '../events.ts';
import type { PantryHold, PantryItem, PantryListSection, PantryProductEntry } from '../types.ts';

/* `motion: true` setzt, wer die DATEN geaendert hat (Artikel angelegt,
 * gespeichert, geloescht): dann zieht die neue Zeile auf, und was dadurch die
 * Stelle wechselt, gleitet (utils/list-motion.ts). Filter und Suche zeichnen
 * ohne Bewegung neu - dort wechselt die Frage, nicht die Liste, und jede
 * hinzukommende Zeile einzeln aufzuziehen waere Unruhe.
 * `hold` keeps one product where it stands under "Running low" (lowProducts). */
export function renderList({ motion = false, hold = null }: { motion?: boolean; hold?: PantryHold | null } = {}): void {
  const list = pantryMod._container?.querySelector<HTMLElement>('#pantry-list');
  if (!list) return;
  if (motion) redrawList(list, () => drawList(list, hold), { selector: PANTRY_ROW, keyAttr: 'data-swipe-id' });
  else drawList(list, hold);
}

function drawList(list: HTMLElement, hold: PantryHold | null) {
  list.removeAttribute('aria-busy');
  list.classList.toggle('pantry-list--filtered', hasFilter());
  const chipRow = list.querySelector(':scope > #pantry-filters');
  const chipScroll = chipRow?.scrollLeft ?? 0;
  const focused = chipRow?.contains?.(document.activeElement) ? document.activeElement as HTMLElement : null;
  const savedOpen = list.querySelector<HTMLDetailsElement>('.pantry-saved-products')?.open;
  const hadStock = list.dataset.hasStock === 'true';
  const batches = presentItems();
  const hasStock = batches.some((item) => Number(item.quantity) > 0);
  list.dataset.hasStock = String(hasStock);
  list.replaceChildren(...(chipRow ? [chipRow] : []));
  if (chipRow && chipScroll) chipRow.scrollLeft = chipScroll;
  focused?.focus({ preventScroll: true });
  renderBulkBar();

  const summary = pantryMod._container?.querySelector<HTMLElement>('.pantry-heading__summary');
  const filtered = hasFilter() || Boolean(state.query);
  if (!filtered && !batches.length && !state.products.some((p) => !pendingProductDeletes.has(p.id))) {
    announce('');
    if (summary) summary.hidden = true;
    list.appendChild(emptyStateEl());
    if (window.lucide) window.lucide.createIcons({ el: list });
    return;
  }

  const items = state.filter === 'low' ? [] : visibleItems();
  // "Running low" lists products, as one flat group without a heading.
  const sections: PantryListSection[] | null = !hasFilter()
    ? productSections(items) as PantryListSection[]
    : (state.filter === 'low' ? [{ key: 'flat', label: null, products: lowProducts(hold) as PantryProductEntry[] }] : null);
  const shown = sections ? sections.reduce((n, s) => n + s.products!.length, 0) : items.length;
  const similar = shown > 0 && similarNamesOnly();
  const resultCount = t('pantry.resultCount', { count: shown });
  if (summary) {
    summary.hidden = false;
    summary.textContent = filtered ? resultCount
      : `${t('pantry.products')}: ${formatQuantity(shown)} · ${t('pantry.locations')}: ${formatQuantity(state.locations.length)}`;
  }
  const announcement = similar ? t('pantry.similarOnly') + ' ' + resultCount : resultCount;
  announce(filtered ? announcement : '');

  if (!shown) {
    // Dieselbe .empty-state-Grammatik wie der leere Vorrat: davor stand hier ein
    // nackter Satz in einer großen Leere, direkt neben einem reich gestalteten
    // Nachbarzustand - und ohne Ausweg (Critique P2).
    list.appendChild(noResultsEl());
    if (window.lucide) window.lucide.createIcons({ el: list });
    return;
  }

  const groups: PantryListSection[] = sections ?? [{ key: 'flat', label: null, items: flatItems(items) }];
  const saved: PantryProductEntry[] = [];
  if (!hasFilter()) {
    for (const group of groups) {
      saved.push(...group.products!.filter((product) => !product.batches.length));
      group.products = group.products!.filter((product) => product.batches.length > 0);
    }
  }

  const savedProducts = saved.length ? html`
    <details class="pantry-saved-products" ?open=${Boolean(state.query) || (hadStock && !hasStock) || (savedOpen ?? !hasStock)}>
      <summary>
        <span>${t('pantry.badgeOut')} (${formatQuantity(saved.length)})</span>
        <i data-lucide="chevron-down" class="icon-md pantry-saved-products__chevron" aria-hidden="true"></i>
      </summary>
      <ul class="row-carrier pantry-rows">${saved.map(productMarkup)}</ul>
    </details>` : nothing;
  list.append(...elementsOf(html`
    ${similar ? html`<p class="form-hint pantry-similar">${t('pantry.similarOnly')}</p>` : nothing}
    ${groups.filter((group) => group.items || group.products?.length).map(groupMarkup)}
    ${savedProducts}`, list.ownerDocument));

  wirePantrySwipe(list);
}

/**
 * One group of the list. Geteilte Gruppen-Grammatik (styles/list-row.css): die
 * Gruppe traegt die weisse Flaeche, die Zeilen darin nur Trennlinien.
 */
function groupMarkup(group: PantryListSection): Markup {
  const heading = group.label
    ? html`<h2 class="list-group__title"><span>${group.label}</span><span class="list-group__count">${group.products!.length}</span></h2>`
    : nothing;
  return html`<section class="list-group pantry-group">${heading}<ul class="row-carrier pantry-rows">${group.products ? group.products.map(productMarkup) : batchRows(group.items!)}</ul></section>`;
}

function batchRows(items: PantryItem[]): Markup[] {
  // Both maps once per render, not once per row (#2118).
  const byProduct = batchesByProduct();
  const stock = productStock();
  return items.map((item) => rowMarkup(withIntent(item), rowOptions(item, byProduct, stock)));
}

/**
 * Kein Treffer für Suche und/oder Filter. Benennt beide Ursachen, statt nur die
 * Suche zu erwähnen: war zusätzlich ein Filter aktiv, blieb er vorher unsichtbar
 * und der Nutzer suchte den Fehler beim Suchbegriff.
 */
export function noResultsEl() {
  const place = state.locations.find((loc) => loc.id === state.locationId);
  const placeName = state.locationId === 'none' ? t('pantry.unlocated') : place ? locationLabel(place.name) : '';
  const status = statusChips[state.filter];
  const filters = [status ? t(status.key) : '', placeName].filter(Boolean);
  const onReset = () => {
    state.query = '';
    selectFilter('all');
    pantryMod._search?.clear();
    renderFilters();
    renderList();
    const all = pantryMod._container?.querySelector<HTMLElement>('#pantry-filters:not([hidden]) [data-filter="all"]');
    (all ?? pantryMod._search?.input)?.focus();
  };
  if (state.query) return searchEmptyEl({ query: state.query, filters, onReset });
  const title = { expired: 'pantry.filterEmptyExpired', soon: 'pantry.filterEmptySoon', low: 'pantry.filterEmptyLow' }[state.filter];
  return emptyStateComponentEl({
    icon: 'list-filter',
    variant: 'no-results',
    title: t(title ?? 'pantry.filterNoResults'),
    description: placeName,
    action: { label: t('pantry.showAll'), onClick: onReset },
  });
}

export function emptyStateEl() {
  // Bei `read` nur der Zustand (Regel 9): Beschreibung („Trage ein ...") und
  // Hinweis (Artikel aus dem Einkauf uebernehmen) laden beide zu einer
  // Handlung ein, die es dann nicht gibt.
  const ro = readOnly();
  return emptyStateComponentEl({
    icon: 'archive',
    title: t('pantry.emptyTitle'),
    description: ro ? undefined : t('pantry.emptyDescription'),
    hint: ro ? undefined : t('emptyHint.pantry'),
    action: ro ? undefined : {
      label: t('pantry.emptyAction'),
      icon: 'plus',
      onClick: () => openItemModal('create'),
    },
  });
}
