/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { DEFAULT_CATEGORY_NAME, categoryLabel } from '/utils/shopping-categories.js';
import { shopState, state } from './state.ts';

/**
 * Die Optionen einer Auswahl ersetzen und die Wahl behalten, wenn es sie noch
 * gibt. Sonst gilt `fallback`, sonst die erste Option.
 */
function setOptions(el: HTMLSelectElement | HTMLDataListElement | null, options: { value: string | number; label?: string }[], fallback?: string | number | null) {
  if (!el?.replaceChildren) return;
  const keep = (el as HTMLSelectElement).value;
  el.replaceChildren(...options.map(({ value, label }) => {
    const option = document.createElement('option');
    option.value = String(value);
    if (label != null) option.textContent = label;
    return option;
  }));
  const has = (v: string | number | null | undefined) => v != null && options.some((o) => String(o.value) === String(v));
  if (has(keep)) (el as HTMLSelectElement).value = keep;
  else if (has(fallback)) (el as HTMLSelectElement).value = String(fallback);
}

const categoryOptions = () => state.categories.map((c) => ({ value: c.name, label: categoryLabel(c.name) }));

export function refreshQuickAddChoices(container: HTMLElement) {
  const select = container?.querySelector?.<HTMLSelectElement>('#item-cat-select');
  if (!select) return;
  const before = select.value;
  setOptions(select, categoryOptions(), DEFAULT_CATEGORY_NAME);
  // Die gewaehlte Kategorie gibt es nicht mehr: das Feld steht wieder auf dem
  // Standard, und das ist keine Wahl von Hand mehr.
  if (select.value !== before) shopState.quickAddCategoryChosen = false;
}

export function refreshItemDialogChoices(panel: HTMLElement) {
  if (!panel?.querySelector) return;
  setOptions(panel.querySelector<HTMLSelectElement>('#item-details-cat'), categoryOptions());
  setOptions(
    panel.querySelector<HTMLSelectElement>('#item-details-list'),
    state.lists.map((l) => ({ value: l.id, label: l.name })),
    state.activeListId,
  );
  setOptions(
    panel.querySelector<HTMLDataListElement>('#item-details-store-options'),
    state.stores.map((st) => ({ value: st.name })),
  );
}
