/**
 * The filter sheet on small screens.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { html } from 'lit-html';
import { openModal } from '/components/modal/index.ts';
import { t } from '/i18n.js';
import { state, subsHooks } from '../state.ts';
import { categoryLabel, dialogBody, paymentMethodLabel } from '../common.ts';
import { reload } from '../data.ts';
import { STATUS_OPTIONS } from '../filters.ts';
import { selectHtml } from '../views/toolbar.ts';
import type { StatusFilter } from '../types.ts';

/**
 * Das Filterblatt (Muster: openCalendarFilters). Ein ANSICHTSBLATT, kein
 * Formular: jede Auswahl wirkt sofort, also `dirtyGuard: false` und kein
 * Speichern-Knopf. Die Neutral-Option heisst „Alle" - das Feldlabel steht
 * darueber. Filtern ist Lesen: das Blatt steht auch bei `budget: read`.
 */
export function openFilterSheet() {
  const content = html`
    <div class="subscriptions-filter-sheet">
      ${selectHtml('subscriptions-category-filter', t('subscriptions.filterLabelCategory'),
        [['', t('common.all')], ...state.meta.categories.map((item) => [item.id, categoryLabel(item)])], state.categoryId)}
      ${selectHtml('subscriptions-method-filter', t('subscriptions.filterLabelMethod'),
        [['', t('common.all')], ...state.meta.payment_methods.map((item) => [item.id, paymentMethodLabel(item)])], state.paymentMethodId)}
      ${selectHtml('subscriptions-status-filter', t('subscriptions.filterLabelStatus'),
        STATUS_OPTIONS.map(([id, key]) => [id, t(key)]), state.status)}
    </div>
    <div class="modal-panel__footer">
      <button type="button" class="btn btn--secondary" id="subscriptions-sheet-reset">${t('subscriptions.resetFilters')}</button>
    </div>
  `;
  openModal({ title: t('subscriptions.filters'), mount: dialogBody(content), size: 'sm', initialFocus: 'first-field', dirtyGuard: false });
  const panel = document.querySelector<HTMLElement>('#shared-modal-overlay .modal-panel');
  if (!panel) return;
  // Jedes Feld schreibt genau seine Eigenschaft. Ein Schreiben ueber einen
  // berechneten Schluessel (`state[field] = value`) faerbt fuer die
  // Datenflussanalyse JEDE Eigenschaft von state ein, auch die Abo-Liste, die
  // im Bearbeiten-Dialog landet (CodeQL js/xss-through-dom, #3052).
  const SETTERS = new Map<string, (value: string) => void>([
    ['subscriptions-category-filter', (value) => { state.categoryId = value; }],
    ['subscriptions-method-filter', (value) => { state.paymentMethodId = value; }],
    ['subscriptions-status-filter', (value) => { state.status = value as StatusFilter; }],
  ]);
  panel.addEventListener('change', async (event: Event) => {
    const set = SETTERS.get((event.target as HTMLSelectElement).id);
    if (!set) return;
    set((event.target as HTMLSelectElement).value);
    await reload();
  });
  panel.querySelector<HTMLButtonElement>('#subscriptions-sheet-reset')?.addEventListener('click', subsHooks.resetFilters);
}

/** Ein offenes Filterblatt zeigt den Stand, den Chips oder Zuruecksetzen gerade gesetzt haben. */
export function syncFilterSheet() {
  const values = {
    'subscriptions-category-filter': state.categoryId,
    'subscriptions-method-filter': state.paymentMethodId,
    'subscriptions-status-filter': state.status,
  };
  for (const [id, value] of Object.entries(values)) {
    const select = document.querySelector<HTMLSelectElement>(`#shared-modal-overlay #${id}`);
    if (select) select.value = value;
  }
}
