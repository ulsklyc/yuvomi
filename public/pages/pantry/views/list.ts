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
import { pantryMod, state } from '../state.ts';
import { withIntent } from '../format.ts';
import { productStock, placeFilterId, visibleItems, flatItems, batchesByProduct, productSections, lowProducts, presentItems, similarNamesOnly } from '../products.ts';
import { readOnly, PANTRY_ROW, announce } from '../common.ts';
import { renderFilters } from './filters.ts';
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
  // Die Chipreihe ist das erste Kind des Ports und ueberlebt den Neuaufbau.
  const chipRow = list.querySelector(':scope > #pantry-filters');
  // Taking the row out and back in resets its scroll position, the one
  // renderFilters() has just set to show the active chip. With a chip per place
  // the active one often sits beyond the edge at 375px (#1448), so keep it.
  const chipScroll = chipRow?.scrollLeft ?? 0;
  list.replaceChildren(...(chipRow ? [chipRow] : []));
  if (chipRow && chipScroll) chipRow.scrollLeft = chipScroll;
  renderBulkBar();

  // A product outlives its last batch (#1448): with products left, the page is
  // not empty, it shows them as out of stock.
  if (!presentItems().length && !state.products.length) {
    list.appendChild(emptyStateEl());
    if (window.lucide) window.lucide.createIcons({ el: list });
    return;
  }

  const items = state.filter === 'low' ? [] : visibleItems();
  // "Running low" lists products, as one flat group without a heading.
  const sections: PantryListSection[] | null = state.filter === 'all'
    ? productSections(items) as PantryListSection[]
    : (state.filter === 'low' ? [{ key: 'flat', label: null, products: lowProducts(hold) as PantryProductEntry[] }] : null);
  const shown = sections ? sections.reduce((n, s) => n + s.products!.length, 0) : items.length;
  const similar = shown > 0 && similarNamesOnly();
  // Filtern und Suchen ändern die Liste, ohne dass sich der Fokus bewegt -
  // ohne Ansage bleibt die neue Trefferzahl für Screenreader unsichtbar.
  if (state.filter !== 'all' || state.query) {
    announce(`${similar ? `${t('pantry.similarOnly')} ` : ''}${t('pantry.resultCount', { count: shown })}`);
  }

  if (!shown) {
    // Dieselbe .empty-state-Grammatik wie der leere Vorrat: davor stand hier ein
    // nackter Satz in einer großen Leere, direkt neben einem reich gestalteten
    // Nachbarzustand - und ohne Ausweg (Critique P2).
    list.appendChild(noResultsEl());
    if (window.lucide) window.lucide.createIcons({ el: list });
    return;
  }

  // Die Sammelaktions-Leiste hängt jetzt im Slot ÜBER dem Scroller
  // (renderBulkBar oben), nicht mehr als erstes Kind der Liste - dort scrollte
  // sie weg, obwohl sie die ganze gefilterte Liste betrifft.

  const groups: PantryListSection[] = sections ?? [{ key: 'flat', label: null, items: flatItems(items) }];
  // The list stays the holder of the shared empty and error states and of the
  // chip row, so lit owns no part of it: the groups come in as finished nodes,
  // their icons drawn.
  list.append(...elementsOf(html`${similar ? html`<p class="form-hint pantry-similar">${t('pantry.similarOnly')}</p>` : nothing}${groups.map(groupMarkup)}`, list.ownerDocument));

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
  // Der geteilte Leerzustand einer leeren Suche (R19): Begriff und Filter als
  // Chips, EIN Knopf hebt beide auf.
  const place = placeFilterId();
  const placeName = state.locations.find((loc) => loc.id === place)?.name;
  const filters = state.filter === 'all' ? []
    : place != null ? [placeName ? locationLabel(placeName) : t('pantry.unlocated')]
      : [t({ expired: 'pantry.filterExpired', soon: 'pantry.filterSoon', low: 'pantry.filterLow' }[state.filter]!)];
  return searchEmptyEl({
    query: state.query,
    filters,
    onReset: () => {
      state.query = '';
      state.filter = 'all';
      // clear() versteckt zugleich den Leeren-Knopf des geteilten Suchfelds;
      // ein blankes `value = ''` ließe ihn über dem leeren Feld stehen.
      pantryMod._search?.clear();
      renderFilters();
      renderList();
      pantryMod._search?.input.focus();
    },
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
