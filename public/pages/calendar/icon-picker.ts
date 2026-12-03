/**
 * The icon picker dialog of the event form.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { attachOverlay } from '/utils/overlay-history.js';
import { inertOutside } from '/utils/background-inert.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { EVENT_ICON_CATEGORIES, eventIconHtml } from '/utils/event-icon.js';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.js';
import { emptyHintHTML } from '/utils/empty-state.js';
import { overlayHost } from '/utils/overlay-host.js';

// The icon library is a classic script (lucide.min.js) that sets window.lucide; this names
// the global for the checker. The declaration is erased, so the calls below stay as they were.
declare const lucide: { createIcons(options?: { el?: Element | null }): void };

function renderIconPickerResults(selectedIcon: string | null | undefined, query = ''): string {
  const q = query.trim().toLowerCase();
  if (q) {
    const filtered = EVENT_ICON_CATEGORIES()
      .flatMap((c) => c.icons)
      .filter((icon) => icon.label.toLowerCase().includes(q) || icon.value.includes(q));
    if (filtered.length === 0) {
      return emptyHintHTML(t('calendar.iconSearchEmpty'));
    }
    return `
      <div class="event-icon-picker__category-icons">
        ${filtered.map((icon) => iconPickerOptionHtml(icon, selectedIcon)).join('')}
      </div>`;
  }
  return EVENT_ICON_CATEGORIES().map((cat) => `
    <div class="event-icon-picker__category">
      <div class="event-icon-picker__category-label">${esc(cat.label)}</div>
      <div class="event-icon-picker__category-icons">
        ${cat.icons.map((icon) => iconPickerOptionHtml(icon, selectedIcon)).join('')}
      </div>
    </div>`).join('');
}

function iconPickerOptionHtml(icon: { value: string; label: string }, selectedIcon: string | null | undefined): string {
  return `
    <button type="button"
            class="event-icon-picker__option ${selectedIcon === icon.value ? 'event-icon-picker__option--active' : ''}"
            data-icon="${icon.value}"
            role="radio"
            aria-checked="${selectedIcon === icon.value ? 'true' : 'false'}"
            aria-label="${esc(icon.label)}"
            title="${esc(icon.label)}">
      ${eventIconHtml(icon.value, 'event-icon-picker__option-icon')}
    </button>`;
}

export function openIconPickerDialog(selectedIcon: string | null | undefined, onSelect: (icon: string) => void, onClose: () => void = () => {}): void {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay event-icon-dialog';
  overlay.setAttribute('aria-modal', 'true');

  const panel = document.createElement('div');
  panel.className = 'modal-panel modal-panel--md event-icon-dialog__panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', t('calendar.iconLabel'));
  panel.insertAdjacentHTML('beforeend', `
    <div class="modal-panel__header">
      <span class="modal-panel__title">${esc(t('calendar.iconLabel'))}</span>
      <button class="modal-panel__close btn--ghost" type="button" aria-label="${esc(t('common.close'))}">
        <i data-lucide="x" class="icon-md" aria-hidden="true"></i>
      </button>
    </div>
    <div class="modal-panel__body event-icon-dialog__body">
      ${renderPageSearch({
        id: 'event-icon-dialog-search',
        label: t('calendar.iconSearchPlaceholder'),
        clearLabel: t('common.searchClear'),
        className: 'event-icon-picker__search',
      } as Parameters<typeof renderPageSearch>[0])}
      <div class="event-icon-dialog__results" id="event-icon-dialog-results" role="radiogroup" aria-label="${esc(t('calendar.iconLabel'))}">
        ${renderIconPickerResults(selectedIcon)}
      </div>
    </div>
  `);

  let releaseBackground: () => void = () => {};
  function close() {
    overlay.remove();
    releaseBackground();
    document.removeEventListener('keydown', onKeydown);
    onClose();
  }
  // Die Zurueck-Geste schliesst zuerst diesen Picker, nicht das Formular
  // darunter (#871).
  attachOverlay(overlay, close);
  function onKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape') close();
  }

  panel.querySelector('.modal-panel__close')?.addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  wirePageSearch(panel, {
    id: 'event-icon-dialog-search',
    delay: 0,
    onQuery: (query: string) => {
      const results = panel.querySelector<HTMLElement>('#event-icon-dialog-results');
      results?.replaceChildren();
      results?.insertAdjacentHTML('beforeend', renderIconPickerResults(selectedIcon, query));
      if (window.lucide) lucide.createIcons({ el: results });
    },
  });
  panel.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLElement>('.event-icon-picker__option');
    if (!btn) return;
    onSelect(btn.dataset.icon!);
    close();
  });

  overlay.appendChild(panel);
  // In den Termin-Dialog, aus dem die Wahl aufgeht: ausserhalb des modalen
  // <dialog> waere sie inert und laege darunter (D7, utils/overlay-host.js).
  overlayHost().appendChild(overlay);
  // Das Termin-Formular darunter ist gesperrt, solange die Wahl offen ist
  // (utils/background-inert.js); freigegeben, bevor onClose() den Fokus zurueckgibt.
  releaseBackground = inertOutside(overlay);
  document.addEventListener('keydown', onKeydown);
  panel.querySelector<HTMLElement>('#event-icon-dialog-search')?.focus();
  if (window.lucide) lucide.createIcons({ el: panel });
}
