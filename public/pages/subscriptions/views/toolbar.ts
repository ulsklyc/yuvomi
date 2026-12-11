/**
 * The toolbar: active filter chips, the tools menu and the select fields.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { state, subsState } from '../state.ts';
import { readOnly, setHtml } from '../common.ts';
import { SORT_OPTIONS, activeFilters } from '../filters.ts';

/**
 * Filterknopf und Chip-Zeile nachziehen. Die Zeile erscheint NUR, wenn etwas
 * einschraenkt - ein leerer Streifen „keine Filter" waere Chrome ohne Auskunft.
 * Jeder Chip nimmt genau seinen Filter zurueck; ab zwei Filtern steht dahinter
 * „Filter zuruecksetzen" fuer alle auf einmal.
 */
export function renderFilters() {
  const filters = activeFilters();
  const button = subsState.container!.querySelector<HTMLElement>('#subscriptions-filters');
  if (button) {
    const count = button.querySelector<HTMLElement>('.subscriptions-filter-btn__count');
    button.classList.toggle('subscriptions-filter-btn--active', filters.length > 0);
    if (count) {
      count.hidden = filters.length === 0;
      count.textContent = String(filters.length);
    }
    // Der Name steht immer als aria-label: mobil faellt die Beschriftung weg
    // (Label-Verlust-Regel), der Knopf ist dann nur noch sein Icon.
    button.setAttribute('aria-label', filters.length ? t('subscriptions.filtersActive', { count: filters.length }) : t('subscriptions.filters'));
  }
  const row = subsState.container!.querySelector<HTMLElement>('#subscriptions-active-filters');
  if (row) {
    row.hidden = filters.length === 0;
    setHtml(row, html`
      ${filters.map((filter) => {
        const label = t('subscriptions.filterChip', { field: filter.field, value: filter.value });
        return html`<button type="button" class="filter-chip filter-chip--sm filter-chip--active subscriptions-filter-chip"
                data-remove-filter="${filter.key}" aria-label="${t('subscriptions.removeFilter', { label })}">
          <span>${label}</span><i data-lucide="x" class="icon-sm" aria-hidden="true"></i>
        </button>`;
      })}
      ${filters.length > 1 ? html`<button type="button" class="btn btn--ghost btn--sm subscriptions-filter-reset" id="subscriptions-reset-filters">${t('subscriptions.resetFilters')}</button>` : nothing}
    `);
    if (window.lucide) window.lucide.createIcons({ el: row });
  }
  syncToolsMenu();
}

/**
 * Das Werkzeug-Menue der Abos (Muster: listToolsMenuHtml in budget.js,
 * documentsToolsMenuMarkup): Sortierung als Einfachauswahl mit Haken, darunter
 * die beiden Verwaltungswege. Die Verwaltung schreibt und faellt bei
 * `budget: read` weg; die Sortierung liest und bleibt. Positionierung, Esc und
 * Pfeiltasten kommen vom geteilten popover-menu, das budget.js an der
 * Seitenwurzel verdrahtet (installPopoverMenus).
 */
export function toolsMenuHtml() {
  const label = t('common.moreActions');
  const check = (on: boolean) => html`<i data-lucide="check" class="icon-md popover-menu__item-check${on ? '' : ' popover-menu__item-check--hidden'}" aria-hidden="true"></i>`;
  return html`
    <button type="button" class="btn btn--secondary btn--icon subscriptions-tools popover-menu__trigger"
            popovertarget="subscriptions-tools-menu" aria-haspopup="menu" aria-expanded="false"
            aria-label="${label}" title="${label}">
      <i data-lucide="ellipsis" class="icon-md" aria-hidden="true"></i>
    </button>
    <div class="popover-menu subscriptions-tools-menu" id="subscriptions-tools-menu" popover role="menu" aria-label="${label}">
      <div class="popover-menu__group" role="group" aria-labelledby="subscriptions-tools-sort-label">
        <div class="popover-menu__label" id="subscriptions-tools-sort-label">${t('subscriptions.filterLabelSort')}</div>
        ${SORT_OPTIONS.map(([id, key]) => {
          const on = state.sort === id;
          return html`
        <button type="button" role="menuitemradio" aria-checked="${on}" class="popover-menu__item" data-sort="${id}">
          ${check(on)}<span>${t(key)}</span>
        </button>`;
        })}
      </div>
      ${readOnly() ? nothing : html`<div class="popover-menu__separator" role="separator"></div>
      <button type="button" role="menuitem" class="popover-menu__item" id="subscriptions-manage">
        <i data-lucide="tags" class="icon-md" aria-hidden="true"></i><span>${t('subscriptions.manageMetadata')}</span>
      </button>
      <button type="button" role="menuitem" class="popover-menu__item" id="subscriptions-settings">
        <i data-lucide="settings-2" class="icon-md" aria-hidden="true"></i><span>${t('subscriptions.settingsTitle')}</span>
      </button>`}
    </div>`;
}

/** Haken und aria-checked der Sortierung nachziehen, ohne das Menue neu zu bauen. */
export function syncToolsMenu() {
  subsState.container?.querySelectorAll<HTMLElement>('#subscriptions-tools-menu [data-sort]').forEach((item) => {
    const on = item.dataset.sort === state.sort;
    item.setAttribute('aria-checked', String(on));
    item.querySelector('.popover-menu__item-check')?.classList.toggle('popover-menu__item-check--hidden', !on);
  });
}

export function selectHtml(id: string, label: string, options: (string | number)[][], value: string) {
  return html`
    <div class="form-group">
      <label class="form-label" for="${id}">${label}</label>
      <select class="form-input" id="${id}">
        ${options.map(([optionValue, optionLabel]) => html`<option value="${String(optionValue)}" ?selected=${String(optionValue) === String(value)}>${optionLabel}</option>`)}
      </select>
    </div>`;
}
