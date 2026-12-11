/**
 * The booking picker over the item form and the linked bookings of the form.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { esc } from '/utils/html.js';
import { formatMoney } from '/utils/money.js';
import { attachOverlay } from '/utils/overlay-history.js';
import { inertOutside } from '/utils/background-inert.js';
import { inventoryState } from '../state.ts';
import { currentMonthStr, ROLES, roleLabel, formatMonthLabel, addMonths } from '../common.ts';

// --------------------------------------------------------
// Buchungs-Auswahl (Overlay im Modal-Panel, wie openDocumentPicker in
// document-attach.js - ein zweites Modal wuerde das Formular darunter
// schliessen). Monatsweise geblaettert wie die Budget-Seite selbst statt
// Volltextsuche - es gibt keine bestehende Suche ueber Buchungen im Projekt.
//
// `includeRole: true` fragt nach der Auswahl noch die Rolle ab (fuer
// "Buchung hinzufuegen" am bestehenden Gegenstand); `false` loest sofort
// mit role:'purchase' auf (Anlegen-Fluss, Kaufpreis-Vorbelegung).
//
// @returns {Promise<{entry: object, role: string}|null>}
// --------------------------------------------------------
export function openBookingPicker(panel, { initialMonth, includeRole = false } = {}) {
  return new Promise((resolve) => {
    let month = initialMonth || currentMonthStr();
    let entries = [];
    let picked = null;

    const overlay = document.createElement('div');
    overlay.className = 'inventory-booking-picker';
    overlay.insertAdjacentHTML('afterbegin', `
      <div class="inventory-booking-picker__panel" role="dialog" aria-modal="true"
           aria-label="${esc(t('inventory.bookingPickerTitle'))}">
        <div class="inventory-booking-picker__header" data-dialog-actions>
          <strong>${esc(t('inventory.bookingPickerTitle'))}</strong>
          <button class="btn btn--icon" type="button" data-picker-close
                  aria-label="${esc(t('common.cancel'))}">
            <i data-lucide="x" aria-hidden="true"></i>
          </button>
        </div>
        <div class="inventory-booking-picker__nav" data-dialog-actions>
          <button class="btn btn--icon" type="button" data-picker-prev
                  aria-label="${esc(t('inventory.bookingPickerPrevMonth'))}">
            <i data-lucide="chevron-left" aria-hidden="true"></i>
          </button>
          <strong data-picker-month></strong>
          <button class="btn btn--icon" type="button" data-picker-next
                  aria-label="${esc(t('inventory.bookingPickerNextMonth'))}">
            <i data-lucide="chevron-right" aria-hidden="true"></i>
          </button>
        </div>
        <div class="inventory-booking-picker__list" data-picker-list>
          <p class="inventory-booking-picker__status">${esc(t('common.loading'))}</p>
        </div>
        <div class="inventory-booking-picker__role" data-picker-role hidden>
          <div class="form-group">
            <label class="form-label" for="inv-picker-role-select">${esc(t('inventory.roleLabel'))}</label>
            <select id="inv-picker-role-select" class="form-input">
              ${ROLES.map((r) => `<option value="${r}">${esc(roleLabel(r))}</option>`).join('')}
            </select>
          </div>
          <div class="inventory-booking-picker__role-footer" data-dialog-actions>
            <button class="btn btn--secondary" type="button" data-picker-role-back>${esc(t('common.back'))}</button>
            <button class="btn btn--primary" type="button" data-picker-role-confirm>${esc(t('inventory.addBooking'))}</button>
          </div>
        </div>
      </div>`);
    panel.append(overlay);
    if (window.lucide) window.lucide.createIcons({ el: overlay });
    const opener = document.activeElement;
    // Das Formular darunter ist gesperrt, solange der Picker offen ist
    // (utils/background-inert.js); freigegeben VOR der Fokus-Rueckgabe.
    const releaseBackground = inertOutside(overlay);
    overlay.querySelector('[data-picker-close]').focus();

    const listEl = overlay.querySelector('[data-picker-list]');
    const monthEl = overlay.querySelector('[data-picker-month]');
    const roleEl = overlay.querySelector('[data-picker-role]');
    const navEl = overlay.querySelector('.inventory-booking-picker__nav');

    const close = (result) => {
      overlay.remove();
      releaseBackground();
      if (opener?.isConnected) opener.focus();
      resolve(result);
    };
    // Liegt ueber einem offenen Modal - die Zurueck-Geste meint zuerst ihn
    // (#871). Ohne Auswahl heisst zu: abgebrochen.
    attachOverlay(overlay, () => close(null));

    const renderList = () => {
      monthEl.textContent = formatMonthLabel(month);
      listEl.replaceChildren();
      if (!entries.length) {
        listEl.insertAdjacentHTML('afterbegin',
          `<p class="inventory-booking-picker__status">${esc(t('inventory.noBookingsThisMonth'))}</p>`);
        return;
      }
      for (const entry of entries) {
        listEl.insertAdjacentHTML('beforeend', `
          <button class="inventory-booking-picker__item" type="button" data-picker-item="${entry.id}">
            <span class="inventory-booking-picker__item-title">${esc(entry.title)}</span>
            <span class="inventory-booking-picker__item-meta">${esc(dateText(entry.date))}</span>
            <span class="inventory-booking-picker__item-amount">${esc(formatMoney(entry.amount, inventoryState._householdCurrency))}</span>
          </button>`);
      }
    };

    const loadMonth = () => {
      listEl.replaceChildren();
      listEl.insertAdjacentHTML('afterbegin', `<p class="inventory-booking-picker__status">${esc(t('common.loading'))}</p>`);
      api.get(`/budget?month=${month}`).then((res) => {
        entries = (res.data || []).filter((e) => !e.recurrence_parent_id && !e.is_pending);
        renderList();
      }).catch(() => {
        listEl.replaceChildren();
        listEl.insertAdjacentHTML('afterbegin',
          `<p class="inventory-booking-picker__status">${esc(t('common.errorGeneric'))}</p>`);
      });
    };

    listEl.addEventListener('click', (event) => {
      const button = event.target.closest('[data-picker-item]');
      if (!button) return;
      picked = entries.find((e) => e.id === Number(button.dataset.pickerItem));
      if (!picked) return;
      if (!includeRole) { close({ entry: picked, role: 'purchase' }); return; }
      roleEl.hidden = false;
      listEl.hidden = true;
      navEl.hidden = true;
    });

    overlay.querySelector('[data-picker-prev]').addEventListener('click', () => { month = addMonths(month, -1); loadMonth(); });
    overlay.querySelector('[data-picker-next]').addEventListener('click', () => { month = addMonths(month, 1); loadMonth(); });
    overlay.querySelectorAll('[data-picker-close]').forEach((button) => button.addEventListener('click', () => close(null)));
    overlay.querySelector('[data-picker-role-back]').addEventListener('click', () => {
      picked = null;
      roleEl.hidden = true;
      listEl.hidden = false;
      navEl.hidden = false;
    });
    overlay.querySelector('[data-picker-role-confirm]').addEventListener('click', () => {
      const role = overlay.querySelector('#inv-picker-role-select').value;
      close({ entry: picked, role });
    });
    overlay.addEventListener('mousedown', (event) => { if (event.target === overlay) close(null); });
    overlay.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.stopPropagation(); close(null); return; }
      if (event.key !== 'Tab') return;
      const focusable = [...overlay.querySelectorAll('button, select')].filter((el) => !el.disabled && !el.closest('[hidden]'));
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
export function renderLinkedEntries(panel, item) {
  const container = panel.querySelector('[data-linked-entries]');
  if (!container) return;
  const links = item.linked_entries || [];

  if (!links.length) {
    container.replaceChildren();
    container.insertAdjacentHTML('beforeend', `<p class="form-hint">${esc(t('inventory.noLinkedBookings'))}</p>`);
    return;
  }

  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', links.map((link) => `
    <div class="inventory-linked-entry-row" data-entry-id="${link.entry_id}">
      <span class="inventory-linked-entry-row__title">${esc(link.title)}</span>
      <span class="inventory-linked-entry-row__role">${esc(roleLabel(link.role))}</span>
      <span class="inventory-linked-entry-row__date">${esc(dateText(link.date))}</span>
      <span class="inventory-linked-entry-row__amount">${esc(formatMoney(link.amount, inventoryState._householdCurrency))}</span>
      <button class="btn btn--icon btn--sm" type="button" data-remove-entry="${link.entry_id}"
              aria-label="${esc(t('inventory.removeBookingAction', { title: link.title }))}">
        <i data-lucide="x" aria-hidden="true"></i>
      </button>
    </div>`).join(''));
  container.insertAdjacentHTML('beforeend', `
    <div class="inventory-linked-entry-total">
      <span>${esc(t('inventory.totalLinkedLabel'))}</span>
      <span>${esc(formatMoney(item.linked_entries_total, inventoryState._householdCurrency))}</span>
    </div>`);

  if (window.lucide) window.lucide.createIcons({ el: container });
}
