/**
 * The item form (create and edit, also mounted inline in the read view), its wiring (field values,
 * warranty status, tracked dates, attachments, bookings, footer) and its modal.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { html, nothing } from 'lit-html';
import { repeat } from 'lit-html/directives/repeat.js';
import { t } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { openModal as openSharedModal, closeModal as closeSharedModal, captureModalContext } from '/components/modal/index.ts';
import { wireBlurValidation } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { renderDocumentAttachField, bindDocumentAttachField } from '/components/document-attach.ts';
import { pathAccess } from '/utils/module-access.ts';
import { canSeeInventoryPrices } from '/permissions.ts';
import { draw, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { advancedSectionMarkup } from '/utils/fold-markup.ts';
import { amountAttrs } from '/utils/amount-attrs.ts';
import { state, inventoryState } from '../state.ts';
import { budgetMonthOf } from '/shared/budget-period.ts';
import { categoryOptions, locationOptions, CONDITIONS, STATUSES, DOCUMENT_CATEGORIES, itemCurrency, categoryTracksOdometer, readOnly, mayChangeItem } from '../common.ts';
import { trackedDateRow, updateWarrantyStatus, wireTrackedDateRows } from './tracked-dates.ts';
import { photoField, wirePhoto } from './item-photo.ts';
import type { InventoryItem, PickedBooking } from '../types.ts';
import { api } from '/api.js';
import { errorSentence } from '/utils/friendly-error.ts';
import { amountToInput } from '/utils/money.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { loadItems } from '../data.ts';
import { renderList, removeItem } from '../views/list.ts';
import { renderLinkedEntries, openBookingPicker } from './booking-picker.ts';
import { closeIfItemGone, saveItem } from './item-save.ts';

/** What the wiring of one form needs: the mode, the item and what the form shows. */
interface ItemFormContext {
  mode: 'create' | 'edit';
  item: InventoryItem | null;
  showsBookings: boolean;
  photoData: string | null;
}

/** The value of a field of the form. */
function field<T extends HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement = HTMLInputElement>(panel: ParentNode, selector: string): T {
  return panel.querySelector<T>(selector)!;
}

function wireItemForm(panel: HTMLElement, context: ItemFormContext) {
  const { mode, showsBookings } = context;
  const isEdit = mode === 'edit';
  let item = context.item as InventoryItem;
  let pickedBooking: PickedBooking | null = null; // nur im Anlegen-Fluss: {entry, role:'purchase'} vor dem Speichern

  field(panel, '#inv-name').value = isEdit ? item.name : '';
  field<HTMLSelectElement>(panel, '#inv-category').value = isEdit ? item.category : 'other';
  field<HTMLSelectElement>(panel, '#inv-location').value = isEdit && item.location_id ? String(item.location_id) : '';
  const priceField = panel.querySelector<HTMLInputElement>('#inv-purchase-price');
  if (priceField) priceField.value = isEdit && item.purchase_price != null ? amountToInput(item.purchase_price, itemCurrency(item)) : '';
  field<HTMLSelectElement>(panel, '#inv-status').value = isEdit ? item.status : 'active';
  field(panel, '#inv-brand').value = isEdit && item.brand ? item.brand : '';
  field(panel, '#inv-model').value = isEdit && item.model ? item.model : '';
  field(panel, '#inv-serial').value = isEdit && item.serial_number ? item.serial_number : '';
  field(panel, '#inv-vendor').value = isEdit && item.vendor ? item.vendor : '';
  field(panel, '#inv-account').value = isEdit && item.account_username ? item.account_username : '';
  field(panel, '#inv-warranty').value = isEdit && item.warranty_months != null ? String(item.warranty_months) : '';
  field<HTMLSelectElement>(panel, '#inv-condition').value = isEdit ? item.condition : 'good';
  field<HTMLTextAreaElement>(panel, '#inv-notes').value = isEdit && item.notes ? item.notes : '';
  field(panel, '#inv-odometer').value = isEdit && item.odometer != null ? String(item.odometer) : '';
  field<HTMLSelectElement>(panel, '#inv-odometer-unit').value = isEdit && item.odometer_unit ? item.odometer_unit : 'km';

  // Kilometerstand ist auf odometer-tragende Kategorien begrenzt (per
  // Voreinstellung nur "Fahrzeuge", Nutzer-Entscheidung 2026-09-17) - andere
  // Gegenstandsarten brauchen keinen Kilometerstand, und ein Kategoriewechsel
  // weg davon blendet die Gruppe wieder aus (saveItem() sendet dann ohnehin
  // null, siehe dort).
  const odometerGroup = panel.querySelector<HTMLElement>('#inv-odometer-group')!;
  field<HTMLSelectElement>(panel, '#inv-category').addEventListener('change', (e) => {
    odometerGroup.hidden = !categoryTracksOdometer((e.target as HTMLSelectElement).value);
  });

  updateWarrantyStatus(panel);
  field(panel, '#inv-purchase-date').addEventListener('input', () => updateWarrantyStatus(panel));
  field(panel, '#inv-warranty').addEventListener('input', () => updateWarrantyStatus(panel));

  wireTrackedDateRows(panel);

  const photo = wirePhoto(panel, context.photoData);

  wireBlurValidation(panel);
  const attachments = bindDocumentAttachField(panel, {
    category: () => field<HTMLSelectElement>(panel, '#inv-attachment-category').value,
    folderKey: 'inventory',
    folderName: t('documents.inventoryFolder'),
    documentName: (file: File) => t('inventory.attachmentDocumentName', {
      name: field(panel, '#inv-name').value.trim() || file.name,
    }),
  });
  if (showsBookings && isEdit) {
    renderLinkedEntries(panel, item);
    panel.querySelector('[data-action="add-booking"]')!.addEventListener('click', async () => {
      const picked = await openBookingPicker(panel, {
        includeRole: true,
        initialMonth: item.purchase_date ? budgetMonthOf(item.purchase_date, inventoryState._budgetMonthStart) : undefined,
      });
      if (!picked) return;
      const owner = inventoryState._container;
      const dialog = captureModalContext();
      try {
        const res = await api.post(`/inventory/items/${item.id}/entries`, {
          entry_id: picked.entry.id, role: picked.role,
        });
        item = res.data;
        renderLinkedEntries(panel, item);
        await reloadAfterSave(() => loadItems());
        renderList({ repaint: true });
      } catch (err) {
        showToast(errorSentence(err), 'danger');
        await closeIfItemGone(err, item.id, owner, dialog);
      }
    });
    panel.querySelector('[data-linked-entries]')!.addEventListener('click', async (event) => {
      const button = (event.target as Element).closest<HTMLElement>('[data-remove-entry]');
      if (!button) return;
      const owner = inventoryState._container;
      const dialog = captureModalContext();
      try {
        const res = await api.delete(`/inventory/items/${item.id}/entries/${button.dataset.removeEntry}`);
        item = res.data;
        renderLinkedEntries(panel, item);
        await loadItems();
        renderList({ repaint: true });
      } catch (err) {
        showToast(errorSentence(err), 'danger');
        await closeIfItemGone(err, item.id, owner, dialog);
      }
    });
  } else if (showsBookings) {
    panel.querySelector('[data-action="link-booking"]')!.addEventListener('click', async () => {
      const picked = await openBookingPicker(panel, { includeRole: false });
      if (!picked) return;
      pickedBooking = picked;
      const chip = panel.querySelector<HTMLElement>('[data-picked-booking-chip]')!;
      chip.hidden = false;
      draw(chip, html`
        <span class="inventory-picked-booking-chip">
          ${t('inventory.pendingBookingLabel', { title: picked.entry.title })}
          <button type="button" data-clear-picked-booking
                  aria-label=${t('inventory.removeBookingAction', { title: picked.entry.title })}>
            <i data-lucide="x" aria-hidden="true"></i>
          </button>
        </span>`);
      chip.querySelector('[data-clear-picked-booking]')!.addEventListener('click', () => {
        pickedBooking = null;
        chip.hidden = true;
        chip.replaceChildren();
      });
      if (window.lucide) window.lucide.createIcons({ el: chip });
      const priceInput = panel.querySelector<HTMLInputElement>('#inv-purchase-price');
      // Nothing is converted, so only a booking in the price's currency is its price.
      if (priceInput && !priceInput.value.trim() && picked.currency === itemCurrency(item)) priceInput.value = amountToInput(Math.abs(picked.entry.amount), itemCurrency(item));
    });
  }

  panel.querySelector('#inv-save')!.addEventListener('click', () => saveItem(panel, mode, item, attachments, pickedBooking, photo.current()));
  panel.querySelector('#inv-delete')?.addEventListener('click', async () => {
    await closeSharedModal({ force: true });
    await removeItem(item);
    refocusAfterRender();
  });
  // `.modal-panel__footer` scoped, NICHT der ganze panel: sonst matcht dies
  // zuerst den Header-X (`.modal-panel__close`, gleiches data-action), der
  // ueber modal.js's eigenen Scan schon verdrahtet ist - ein zweiter
  // Listener dort fuehrt bei ungespeicherten Aenderungen zu einem
  // Doppel-Close-Rennen gegen den "verwerfen?"-Dialog.
  panel.querySelector('.modal-panel__footer [data-action="close-modal"]')?.addEventListener('click', () => closeSharedModal());

  if (window.lucide) window.lucide.createIcons({ el: panel });
}

// --------------------------------------------------------
// Gegenstands-Formular (Anlegen/Bearbeiten, ausserdem inline in die
// Detailansicht oben gemountet, siehe buildItemForm/openItemDetail)
// --------------------------------------------------------

/** The form drawn once per open, and its wiring. */
export interface ItemForm {
  title: string;
  view: Markup;
  wire: (panel: HTMLElement) => void;
}

/** An option per key, its label from `<prefix><Key>` (`inventory.conditionGood`). */
function keyedOptions(keys: string[], prefix: string): Markup {
  return html`${repeat(keys, (k) => k, (k) => html`<option value=${k}>${t(`${prefix}${k.charAt(0).toUpperCase()}${k.slice(1)}`)}</option>`)}`;
}

/**
 * Baut Titel, Markup und Verdrahtung des Gegenstands-Formulars in einem
 * Stueck. Eigene Funktion, weil dasselbe Formular an zwei Stellen entsteht:
 * im regulaeren Modal (Neuanlage/Bearbeiten ueber den Listen-Klick) und
 * nachtraeglich gemountet im Formular-Pane der Detailansicht (Task 5).
 * Gleiches Muster wie public/pages/contacts.js#buildContactForm.
 */
export function buildItemForm({ mode, item = null }: { mode: 'create' | 'edit'; item?: InventoryItem | null }): ItemForm {
  const isEdit = mode === 'edit';
  const edited = item as InventoryItem;
  // Verknuepfte Buchungen kommen aus dem Budget: ohne dessen Leserecht liefert
  // der Server keine und antwortet auf jedes Nachschlagen mit 404. Abschnitt
  // und Knoepfe fallen dann weg - "keine verknuepften Buchungen" waere falsch,
  // und "Buchung hinzufuegen" endete im Fehler (Regel 1 in
  // utils/module-access.ts, Muster wie attachmentDetailEntries()).
  const showsBookings = pathAccess('/budget') !== 'none';
  const photoData = isEdit && edited.photo_data ? edited.photo_data : null;

  const documentCategoryOptions = html`${repeat(DOCUMENT_CATEGORIES, (c) => c,
    (c) => html`<option value=${c} ?selected=${c === 'warranty'}>${t(`documents.category.${c}`)}</option>`)}`;

  // SELTENES HINTER „WEITERE ANGABEN" (Critique 2026-10-16, D4). Der Dialog
  // zeigte bis zu 22 Felder; vorn stehen jetzt Name, Kategorie, Ort und Status
  // (beim Bearbeiten dazu die verknuepften Buchungen). Kauf, Garantie, Foto und
  // Dokumente stehen dahinter, und die zweite Zeile des Aufklappers nennt sie,
  // damit man sie findet.
  const view = html`
      <div class="form-group">
        <label class="form-label" for="inv-name">${t('common.nameLabel')}${foreign(REQUIRED_MARK)}</label>
        <input id="inv-name" class="form-input" type="text" required placeholder=${t('inventory.namePlaceholder')}>
      </div>
      <div class="form-pair form-pair--wide">
        <div class="form-group">
          <label class="form-label" for="inv-category">${t('inventory.categoryLabel')}</label>
          <select id="inv-category" class="form-input">${categoryOptions(state.categories)}</select>
        </div>
        <div class="form-group">
          <label class="form-label" for="inv-location">${t('inventory.locationLabel')}</label>
          <select id="inv-location" class="form-input">${/* the same helper redraws the choice when the chosen location is gone on save (#1909) */ locationOptions()}</select>
        </div>
      </div>
      <div class="form-group">
        <label class="form-label" for="inv-status">${t('inventory.statusLabel')}</label>
        <select id="inv-status" class="form-input">${keyedOptions(STATUSES, 'inventory.status')}</select>
      </div>
      ${isEdit && showsBookings ? html`
      <div class="form-group">
        <span class="form-label">${t('inventory.linkedBookingsLabel')}</span>
        <div class="inventory-linked-entries" data-linked-entries></div>
        <button class="btn btn--secondary btn--sm" type="button" data-action="add-booking">
          <i data-lucide="plus" aria-hidden="true"></i> ${t('inventory.addBooking')}
        </button>
      </div>` : nothing}
      ${advancedSectionMarkup(html`
        <div class="form-pair form-pair--wide">
          <div class="form-group">
            <label class="form-label" for="inv-purchase-date">${t('inventory.purchaseDateLabel')}</label>
            <yuvomi-datepicker id="inv-purchase-date" type="date"
                               value="${isEdit && edited.purchase_date ? edited.purchase_date : ''}"></yuvomi-datepicker>
          </div>
          ${canSeeInventoryPrices() ? html`<div class="form-group">
            <label class="form-label" for="inv-purchase-price">${t('inventory.purchasePriceLabel')}</label>
            <input id="inv-purchase-price" class="form-input" ${amountAttrs(itemCurrency(item), '')}>
          </div>` : nothing}
        </div>
        ${!isEdit && showsBookings ? html`
        <div class="form-group">
          <button class="btn btn--secondary btn--sm" type="button" data-action="link-booking">
            <i data-lucide="link" aria-hidden="true"></i> ${t('inventory.linkBooking')}
          </button>
          <div data-picked-booking-chip hidden></div>
        </div>` : nothing}
        ${photoField(photoData)}
        <div class="form-pair form-pair--wide">
          <div class="form-group">
            <label class="form-label" for="inv-brand">${t('inventory.brandLabel')}</label>
            <input id="inv-brand" class="form-input" type="text">
          </div>
          <div class="form-group">
            <label class="form-label" for="inv-model">${t('inventory.modelLabel')}</label>
            <input id="inv-model" class="form-input" type="text">
          </div>
        </div>
        <div class="form-pair form-pair--wide">
          <div class="form-group">
            <label class="form-label" for="inv-serial">${t('inventory.serialNumberLabel')}</label>
            <input id="inv-serial" class="form-input" type="text">
          </div>
          <div class="form-group">
            <label class="form-label" for="inv-vendor">${t('inventory.vendorLabel')}</label>
            <input id="inv-vendor" class="form-input" type="text">
          </div>
          <div class="form-group">
            <label class="form-label" for="inv-account">${t('inventory.accountUsernameLabel')}</label>
            <input id="inv-account" class="form-input" type="text" maxlength="200"
                   autocomplete="off" spellcheck="false">
            <p class="form-hint">${t('inventory.accountUsernameHint')}</p>
          </div>
        </div>
        <div class="form-pair form-pair--wide">
          <div class="form-group">
            <label class="form-label" for="inv-warranty">${t('inventory.warrantyMonthsLabel')}</label>
            <input id="inv-warranty" class="form-input" type="number" min="0" max="600" step="1" inputmode="numeric">
            <p class="inventory-warranty-status" id="inv-warranty-status" hidden></p>
          </div>
          <div class="form-group">
            <label class="form-label" for="inv-condition">${t('inventory.conditionLabel')}</label>
            <select id="inv-condition" class="form-input">${keyedOptions(CONDITIONS, 'inventory.condition')}</select>
          </div>
        </div>
        <div class="form-pair form-pair--wide" id="inv-odometer-group" ?hidden=${!categoryTracksOdometer(isEdit ? edited.category : 'other')}>
          <div class="form-group">
            <label class="form-label" for="inv-odometer">${t('inventory.odometerLabel')}</label>
            <input id="inv-odometer" class="form-input" type="number" min="0" step="1" inputmode="numeric">
          </div>
          <div class="form-group">
            <label class="form-label" for="inv-odometer-unit">${t('inventory.odometerUnitLabel')}</label>
            <select id="inv-odometer-unit" class="form-input">
              <option value="km">${t('inventory.odometerUnitKm')}</option>
              <option value="mi">${t('inventory.odometerUnitMi')}</option>
            </select>
          </div>
          <div class="form-group">
            <label class="form-label" for="inv-odometer-on">${t('inventory.odometerOnLabel')}</label>
            <yuvomi-datepicker id="inv-odometer-on" type="date"
                               value="${isEdit && edited.odometer_on ? edited.odometer_on : ''}"></yuvomi-datepicker>
          </div>
        </div>
        <div class="form-group">
          <span class="form-label">${t('inventory.trackedDatesLabel')}</span>
          <p class="inventory-tracked-dates-hint">${t('inventory.trackedDatesHint')}</p>
          <div class="inventory-tracked-dates-rows" id="inv-tracked-dates-rows">
            ${(isEdit ? (edited.tracked_dates || []) : []).map((d) => trackedDateRow(d))}
          </div>
          <button type="button" class="btn btn--secondary btn--sm" id="inv-tracked-dates-add">
            <i data-lucide="plus" aria-hidden="true"></i> ${t('inventory.addTrackedDate')}
          </button>
        </div>
        <div class="form-group">
          <label class="form-label" for="inv-notes">${t('inventory.notesLabel')}</label>
          <textarea id="inv-notes" class="form-input" rows="3" placeholder=${t('inventory.notesPlaceholder')}></textarea>
        </div>
        <div class="form-group">
          <label class="form-label" for="inv-attachment-category">${t('inventory.attachmentCategoryLabel')}</label>
          <select id="inv-attachment-category" class="form-input">${documentCategoryOptions}</select>
        </div>
        ${renderDocumentAttachField({
          attachments: isEdit ? (edited.attachments || []) : [],
          label: t('inventory.attachmentsLabel'),
          hint: t('inventory.attachmentsHint'),
        })}`,
      {
        label: t('modal.moreDetails'),
        hint: t('inventory.moreDetailsHint'),
        open: isEdit && (!!edited.brand || !!edited.model || !!edited.serial_number || !!edited.notes
          || !!edited.photo_data || (edited.attachments?.length ?? 0) > 0
          // Kilometerstand auf einen Blick zeigen: entweder schon gesetzt,
          // oder die Kategorie, fuer die er am haeufigsten gebraucht wird.
          || edited.odometer != null || categoryTracksOdometer(edited.category)),
      })}
      <div class="modal-panel__footer modal-panel__footer--plain">
        ${isEdit ? html`<button type="button" class="btn btn--danger-outline" id="inv-delete"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}</button>` : nothing}
        <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
        <button type="button" class="btn btn--primary" id="inv-save">${isEdit ? t('common.save') : t('common.add')}</button>
      </div>`;

  // EIN NOMEN FUER BEIDE WEGE (R22, a4 P3): angelegt wird ein "Gegenstand",
  // bearbeitet wurde ein "Artikel" (`common.editItem`, das Wort des Einkaufs).
  return {
    title: isEdit ? t('inventory.editItem') : t('inventory.addItem'),
    view,
    wire: (panel) => wireItemForm(panel, { mode, item, showsBookings, photoData }),
  };
}

export function openItemModal(mode: 'create' | 'edit', item: InventoryItem | null = null) {
  // DER EINE RIEGEL: jeder Anlege- und Bearbeitungsweg endet hier - FAB,
  // Leerzustand, Tastenkuerzel „n" (klickt den FAB), Enter auf der Zeile und
  // „Bearbeiten" aus der Detailspalte.
  if (readOnly()) return;
  if (mode === 'edit' && !mayChangeItem(item)) return;
  const form = buildItemForm({ mode, item });
  // Anlegen: Buehne zuerst, Felder nach dem ersten Bild (modal.js `staged`, R21 a6).
  openSharedModal({
    title: form.title, size: 'md', mount: (body: HTMLElement) => draw(body, form.view), onSave: form.wire, staged: mode === 'create',
  });
}
