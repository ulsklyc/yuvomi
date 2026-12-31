/**
 * The booking picker over the item form and the linked bookings of the form.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { html, nothing } from 'lit-html';
import { conversionText } from '/utils/budget-conversion.ts';
import { repeat } from 'lit-html/directives/repeat.js';
import { draw } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { formatMoney } from '/utils/money.ts';
import { attachOverlay } from '/utils/overlay-history.ts';
import { inertOutside } from '/utils/background-inert.ts';
import { inventoryState } from '../state.ts';
import { budgetMonthOf } from '/shared/budget-period.ts';
import { todayKey } from '/shared/date.ts';
import { withBudgetRange } from '/utils/date-format.ts';
import { ROLES, roleLabel, formatMonthLabel, addMonths } from '../common.ts';
import type { BudgetEntry, InventoryItem, PickedBooking } from '../types.ts';

/** One line of the picker: a muted status sentence. */
function pickerStatus(text: string): Markup {
  return html`<p class="inventory-booking-picker__status">${text}</p>`;
}

// --------------------------------------------------------
// Buchungs-Auswahl (Overlay im Modal-Panel, wie openDocumentPicker in
// document-attach.ts - ein zweites Modal wuerde das Formular darunter
// schliessen). Monatsweise geblaettert wie die Budget-Seite selbst statt
// Volltextsuche - es gibt keine bestehende Suche ueber Buchungen im Projekt.
//
// `includeRole: true` fragt nach der Auswahl noch die Rolle ab (fuer
// "Buchung hinzufuegen" am bestehenden Gegenstand); `false` loest sofort
// mit role:'purchase' auf (Anlegen-Fluss, Kaufpreis-Vorbelegung).
//
// @returns {Promise<{entry: object, role: string}|null>}
// --------------------------------------------------------
export function openBookingPicker(panel: HTMLElement, { initialMonth, includeRole = false }: { initialMonth?: string; includeRole?: boolean } = {}): Promise<PickedBooking | null> {
  return new Promise<PickedBooking | null>((resolve) => {
    const startDay = inventoryState._budgetMonthStart;
    let month = initialMonth || budgetMonthOf(todayKey(), startDay);
    let entries: BudgetEntry[] = [];
    let picked: BudgetEntry | null = null;

    // A booking is in the currency of its account (#3785). Undefined where that cannot be told:
    // then no amount is written, rather than a wrong one.
    const household = inventoryState._householdCurrency;
    let accountCurrencies = new Map<number, string>();
    const accountsRead = api.get('/budget/accounts?include_archived=1')
      .then((res: { data?: { accounts?: { id: number; currency?: string | null }[] } }) => {
        accountCurrencies = new Map((res.data?.accounts ?? []).map((a) => [a.id, a.currency || household]));
      }).catch(() => {});
    const currencyOf = (entry: BudgetEntry) => (entry.account_id == null ? household : accountCurrencies.get(entry.account_id));

    const overlay = document.createElement('div');
    overlay.className = 'inventory-booking-picker';
    draw(overlay, html`
      <div class="inventory-booking-picker__panel" role="dialog" aria-modal="true"
           aria-label="${t('inventory.bookingPickerTitle')}">
        <div class="inventory-booking-picker__header" data-dialog-actions>
          <strong>${t('inventory.bookingPickerTitle')}</strong>
          <button class="btn btn--icon" type="button" data-picker-close
                  aria-label="${t('common.cancel')}">
            <i data-lucide="x" aria-hidden="true"></i>
          </button>
        </div>
        <div class="inventory-booking-picker__nav" data-dialog-actions>
          <button class="btn btn--icon" type="button" data-picker-prev
                  aria-label="${t('inventory.bookingPickerPrevMonth')}">
            <i data-lucide="chevron-left" aria-hidden="true"></i>
          </button>
          <strong data-picker-month></strong>
          <button class="btn btn--icon" type="button" data-picker-next
                  aria-label="${t('inventory.bookingPickerNextMonth')}">
            <i data-lucide="chevron-right" aria-hidden="true"></i>
          </button>
        </div>
        <div class="inventory-booking-picker__list" data-picker-list>
          <p class="inventory-booking-picker__status">${t('common.loading')}</p>
        </div>
        <div class="inventory-booking-picker__role" data-picker-role hidden>
          <div class="form-group">
            <label class="form-label" for="inv-picker-role-select">${t('inventory.roleLabel')}</label>
            <select id="inv-picker-role-select" class="form-input">
              ${repeat(ROLES, (r) => r, (r) => html`<option value=${r}>${roleLabel(r)}</option>`)}
            </select>
          </div>
          <div class="inventory-booking-picker__role-footer" data-dialog-actions>
            <button class="btn btn--secondary" type="button" data-picker-role-back>${t('common.back')}</button>
            <button class="btn btn--primary" type="button" data-picker-role-confirm>${t('inventory.addBooking')}</button>
          </div>
        </div>
      </div>`, 'afterbegin');
    panel.append(overlay);
    if (window.lucide) window.lucide.createIcons({ el: overlay });
    const opener = document.activeElement as HTMLElement | null;
    // Das Formular darunter ist gesperrt, solange der Picker offen ist
    // (utils/background-inert.ts); freigegeben VOR der Fokus-Rueckgabe.
    const releaseBackground = inertOutside(overlay);
    overlay.querySelector<HTMLElement>('[data-picker-close]')!.focus();

    const listEl = overlay.querySelector<HTMLElement>('[data-picker-list]')!;
    const monthEl = overlay.querySelector<HTMLElement>('[data-picker-month]')!;
    const roleEl = overlay.querySelector<HTMLElement>('[data-picker-role]')!;
    const navEl = overlay.querySelector<HTMLElement>('.inventory-booking-picker__nav')!;

    const close = (result: PickedBooking | null) => {
      overlay.remove();
      releaseBackground();
      if (opener?.isConnected) opener.focus();
      resolve(result);
    };
    // Liegt ueber einem offenen Modal - die Zurueck-Geste meint zuerst ihn
    // (#871). Ohne Auswahl heisst zu: abgebrochen.
    attachOverlay(overlay, () => close(null));

    const renderList = () => {
      monthEl.textContent = withBudgetRange(formatMonthLabel(month), month, startDay);
      if (!entries.length) {
        draw(listEl, pickerStatus(t('inventory.noBookingsThisMonth')));
        return;
      }
      draw(listEl, html`${repeat(entries, (entry) => entry.id, (entry) => html`
          <button class="inventory-booking-picker__item" type="button" data-picker-item=${entry.id}>
            <span class="inventory-booking-picker__item-title">${entry.title}</span>
            <span class="inventory-booking-picker__item-meta">${dateText(entry.date)}</span>
            <span class="inventory-booking-picker__item-amount">${currencyOf(entry) ? formatMoney(entry.amount, currencyOf(entry)) : nothing}</span>
          </button>`)}`);
    };

    const loadMonth = () => {
      draw(listEl, pickerStatus(t('common.loading')));
      Promise.all([api.get(`/budget?month=${month}`), accountsRead]).then(([res]: [{ data?: BudgetEntry[] }, void]) => {
        entries = (res.data || []).filter((e) => !e.recurrence_parent_id && !e.is_pending);
        renderList();
      }).catch(() => {
        draw(listEl, pickerStatus(t('common.errorGeneric')));
      });
    };

    listEl.addEventListener('click', (event) => {
      const button = (event.target as Element).closest<HTMLElement>('[data-picker-item]');
      if (!button) return;
      picked = entries.find((e) => e.id === Number(button.dataset.pickerItem)) ?? null;
      if (!picked) return;
      if (!includeRole) { close({ entry: picked, role: 'purchase', currency: currencyOf(picked) }); return; }
      roleEl.hidden = false;
      listEl.hidden = true;
      navEl.hidden = true;
    });

    overlay.querySelector('[data-picker-prev]')!.addEventListener('click', () => { month = addMonths(month, -1); loadMonth(); });
    overlay.querySelector('[data-picker-next]')!.addEventListener('click', () => { month = addMonths(month, 1); loadMonth(); });
    overlay.querySelectorAll('[data-picker-close]').forEach((button) => button.addEventListener('click', () => close(null)));
    overlay.querySelector('[data-picker-role-back]')!.addEventListener('click', () => {
      picked = null;
      roleEl.hidden = true;
      listEl.hidden = false;
      navEl.hidden = false;
    });
    overlay.querySelector('[data-picker-role-confirm]')!.addEventListener('click', () => {
      const role = overlay.querySelector<HTMLSelectElement>('#inv-picker-role-select')!.value;
      close({ entry: picked!, role, currency: currencyOf(picked!) });
    });
    overlay.addEventListener('mousedown', (event) => { if (event.target === overlay) close(null); });
    overlay.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.stopPropagation(); close(null); return; }
      if (event.key !== 'Tab') return;
      const focusable = [...overlay.querySelectorAll<HTMLButtonElement | HTMLSelectElement>('button, select')].filter((el) => !el.disabled && !el.closest('[hidden]'));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });

    loadMonth();
  });
}

/** (Re-)rendert die "Verknuepfte Buchungen"-Sektion im Bearbeiten-Formular. */
export function renderLinkedEntries(panel: ParentNode, item: InventoryItem) {
  const container = panel.querySelector('[data-linked-entries]');
  if (!container) return;
  const links = item.linked_entries || [];

  if (!links.length) {
    draw(container, html`<p class="form-hint">${t('inventory.noLinkedBookings')}</p>`);
    return;
  }

  const conversion = conversionText(item.linked_entries_conversion);
  draw(container, html`${repeat(links, (link) => link.entry_id, (link) => html`
    <div class="inventory-linked-entry-row" data-entry-id=${link.entry_id}>
      <span class="inventory-linked-entry-row__title">${link.title}</span>
      <span class="inventory-linked-entry-row__role">${roleLabel(link.role)}</span>
      <span class="inventory-linked-entry-row__date">${dateText(link.date)}</span>
      <span class="inventory-linked-entry-row__amount">${formatMoney(link.amount, link.currency || inventoryState._householdCurrency)}</span>
      <button class="btn btn--icon btn--sm" type="button" data-remove-entry=${link.entry_id}
              aria-label=${t('inventory.removeBookingAction', { title: link.title })}>
        <i data-lucide="x" aria-hidden="true"></i>
      </button>
    </div>`)}
    <div class="inventory-linked-entry-total">
      <span>${t('inventory.totalLinkedLabel')}</span>
      <span>${formatMoney(item.linked_entries_total, inventoryState._householdCurrency)}</span>
    </div>
    ${conversion ? html`<p class="inventory-conversion-note">${conversion}</p>` : nothing}`);

}
