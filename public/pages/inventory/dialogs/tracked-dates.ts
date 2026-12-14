/**
 * The warranty status and the tracked date rows of the item form.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { html } from 'lit-html';
import { draw, fieldDefault } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { warrantyStatus, dateStatus } from '/utils/inventory-warranty.js';
import { MAX_TRACKED_DATES_PER_ITEM } from '../common.ts';

/** The fields a tracked date row starts from; a new row starts from the defaults. */
type TrackedDateDraft = {
  label?: string;
  date?: string | null;
  reminder_offset_days?: number | null;
  interval_months?: number | string | null;
  interval_distance?: number | string | null;
};

export function updateWarrantyStatus(panel: ParentNode) {
  const statusEl = panel.querySelector<HTMLElement>('#inv-warranty-status')!;
  const purchaseDate = panel.querySelector<HTMLInputElement>('#inv-purchase-date')!.value;
  const warrantyRaw = panel.querySelector<HTMLInputElement>('#inv-warranty')!.value.trim();
  const status = warrantyStatus({
    purchase_date: purchaseDate || null,
    warranty_months: warrantyRaw === '' ? null : Number(warrantyRaw),
  });

  if (!status) {
    statusEl.hidden = true;
    statusEl.className = 'inventory-warranty-status';
    return;
  }

  statusEl.hidden = false;
  statusEl.className = `inventory-warranty-status inventory-warranty-status--${status.state}`;
  // Der Key direkt, ohne Date-Umweg: `new Date(key + 'T00:00:00')` ist
  // Mitternacht der BROWSER-Zone, und in einer Haushaltszone westlich davon
  // faellt der angezeigte Tag dann auf den Vortag (#829 Teil 3).
  const formattedDate = dateText(status.endDateKey);
  if (status.state === 'expired') {
    statusEl.textContent = t('inventory.warrantyStatusExpired', { date: formattedDate });
  } else if (status.state === 'expiring') {
    // Parameter heisst `count`, nicht `days`: nur ein numerischer `count` waehlt
    // in public/i18n.js die Pluralvariante (_one/_other). Mit `days` stand hier
    // "in 1 Tagen" (#534, gleiche Fehlerklasse).
    statusEl.textContent = t('inventory.warrantyStatusExpiringSoon', { count: status.days });
  } else {
    statusEl.textContent = t('inventory.warrantyStatusValid', { date: formattedDate });
  }
}

/** The value attribute of an interval field: empty for "no interval". */
function intervalValue(value: number | string | null | undefined): string {
  return value == null ? '' : String(value);
}

export function trackedDateRow({
  label = '', date = '', reminder_offset_days = 30, interval_months = '', interval_distance = '',
}: TrackedDateDraft = {}): Markup {
  return html`
    <div class="inventory-tracked-date-row" data-tracked-date-row>
      <input class="form-input js-tracked-date-label" type="text" maxlength="100"
             placeholder=${t('inventory.trackedDateLabelPlaceholder')} ${fieldDefault(label ?? '')}>
      <yuvomi-datepicker class="js-tracked-date-date" type="date" value="${date ?? ''}"></yuvomi-datepicker>
      <input class="form-input js-tracked-date-offset" type="number" min="0" max="365" step="1"
             ${fieldDefault(String(reminder_offset_days))} aria-label=${t('inventory.trackedDateRemindBeforeLabel')}>
      <span class="inventory-tracked-date-row__countdown" data-countdown></span>
      <button type="button" class="btn btn--ghost btn--icon js-tracked-date-remove"
              aria-label=${t('inventory.removeTrackedDateAction')}>
        <i data-lucide="x" class="icon-md" aria-hidden="true"></i>
      </button>
      <div class="inventory-tracked-date-row__intervals">
        <input class="form-input js-tracked-date-interval-months" type="number" min="1" max="600" step="1"
               placeholder=${t('inventory.trackedDateIntervalMonthsPlaceholder')}
               aria-label=${t('inventory.trackedDateIntervalMonthsLabel')}
               ${fieldDefault(intervalValue(interval_months))}>
        <input class="form-input js-tracked-date-interval-distance" type="number" min="1" step="1"
               placeholder=${t('inventory.trackedDateIntervalDistancePlaceholder')}
               aria-label=${t('inventory.trackedDateIntervalDistanceLabel')}
               ${fieldDefault(intervalValue(interval_distance))}>
      </div>
    </div>`;
}

function updateTrackedDateRowCountdown(row: Element) {
  const countdownEl = row.querySelector<HTMLElement>('[data-countdown]')!;
  const dateVal = row.querySelector<HTMLInputElement>('.js-tracked-date-date')!.value;
  const status = dateStatus(dateVal || null);
  if (!status) { countdownEl.textContent = ''; return; }
  if (status.days < 0) countdownEl.textContent = t('inventory.trackedDateOverdueDays', { count: Math.abs(status.days) });
  else if (status.days === 0) countdownEl.textContent = t('inventory.trackedDateDueToday');
  else countdownEl.textContent = t('inventory.trackedDateInDays', { count: status.days });
}

/** Verdrahtet Hinzufuegen/Entfernen der Fristen-Zeilen, gleiches Muster wie
 *  public/pages/calendar/reminders.ts#wireReminderRows (Mehrfach-Erinnerungen). */
export function wireTrackedDateRows(panel: ParentNode) {
  const rowsEl = panel.querySelector<HTMLElement>('#inv-tracked-dates-rows');
  const addBtn = panel.querySelector<HTMLButtonElement>('#inv-tracked-dates-add');
  if (!rowsEl) return;

  const rowCount = () => rowsEl.querySelectorAll('[data-tracked-date-row]').length;
  const syncAddState = () => { if (addBtn) addBtn.disabled = rowCount() >= MAX_TRACKED_DATES_PER_ITEM; };

  const wireRow = (row: Element) => {
    updateTrackedDateRowCountdown(row);
    row.querySelector('.js-tracked-date-date')!.addEventListener('input', () => updateTrackedDateRowCountdown(row));
  };

  rowsEl.querySelectorAll('[data-tracked-date-row]').forEach(wireRow);

  const appendRow = () => {
    draw(rowsEl, trackedDateRow(), 'beforeend');
    const newRow = rowsEl.lastElementChild!;
    if (window.lucide) window.lucide.createIcons({ el: newRow });
    wireRow(newRow);
    syncAddState();
  };

  rowsEl.addEventListener('click', (e) => {
    const rm = (e.target as Element).closest('.js-tracked-date-remove');
    if (!rm) return;
    rm.closest('[data-tracked-date-row]')?.remove();
    syncAddState();
  });

  addBtn?.addEventListener('click', () => {
    if (rowCount() >= MAX_TRACKED_DATES_PER_ITEM) return;
    appendRow();
  });

  syncAddState();
}

export function collectTrackedDates(panel: ParentNode) {
  const field = (row: Element, selector: string) => row.querySelector<HTMLInputElement>(selector)!.value;
  return [...panel.querySelectorAll('[data-tracked-date-row]')].map((row) => {
    // Kein `|| 30`: eine explizite 0 ("am Tag selbst erinnern") ist falsy und
    // wuerde sonst still zu 30 umgeschrieben. 0 ist ueberall sonst gueltig
    // (input min="0", Server-Validator >= 0, DB-CHECK BETWEEN 0 AND 365).
    const rawOffset = field(row, '.js-tracked-date-offset').trim();
    const offset = Number(rawOffset);
    const rawIntervalMonths = field(row, '.js-tracked-date-interval-months').trim();
    const rawIntervalDistance = field(row, '.js-tracked-date-interval-distance').trim();
    return {
      label: field(row, '.js-tracked-date-label').trim(),
      date: field(row, '.js-tracked-date-date') || null,
      reminder_offset_days: rawOffset === '' || !Number.isFinite(offset) ? 30 : offset,
      // Leer bleibt NULL (heutiges Einmal-Verhalten) - kein Default wie beim
      // Vorlauf oben, siehe server/routes/inventory/item-dates.js.
      interval_months: rawIntervalMonths === '' ? null : Number(rawIntervalMonths),
      interval_distance: rawIntervalDistance === '' ? null : Number(rawIntervalDistance),
    };
  }).filter((d) => d.label && d.date);
}
