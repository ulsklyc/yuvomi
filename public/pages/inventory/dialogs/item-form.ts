/**
 * The item form (create and edit, also mounted inline in the read view) and its modal.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc, REQUIRED_MARK } from '/utils/html.js';
import { openModal as openSharedModal, closeModal as closeSharedModal, advancedSection, wireBlurValidation, refocusAfterRender, captureModalContext } from '/components/modal.js';
import { errorSentence } from '/utils/friendly-error.js';
import { amountToInput } from '/utils/money.js';
import { amountInputAttrs } from '/utils/amount-field.js';
import { renderDocumentAttachField, bindDocumentAttachField } from '/components/document-attach.js';
import { pathAccess } from '/utils/module-access.js';
import { canSeeInventoryPrices } from '/permissions.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';
import { state, inventoryState } from '../state.ts';
import { categoryOptionsHtml, locationOptionsHtml, CONDITIONS, STATUSES, DOCUMENT_CATEGORIES, itemCurrency, categoryTracksOdometer, readOnly, mayChangeItem } from '../common.ts';
import { loadItems } from '../data.ts';
import { renderList, removeItem } from '../views/list.ts';
import { renderLinkedEntries, openBookingPicker } from './booking-picker.ts';
import { trackedDateRowHtml, updateWarrantyStatus, wireTrackedDateRows } from './tracked-dates.ts';
import { closeIfItemGone, saveItem } from './item-save.ts';

// --------------------------------------------------------
// Gegenstands-Formular (Anlegen/Bearbeiten, ausserdem inline in die
// Detailansicht oben gemountet, siehe buildItemForm/openItemDetail)
// --------------------------------------------------------

/** Vorschau im Formular-Editor: Bild oder ein neutrales Platzhalter-Icon -
 *  anders als birthdays.js's Initialen, die fuer einen Gegenstand keinen
 *  Sinn ergeben. */
function photoPreviewHtml(photoData) {
  if (photoData) return `<img class="inventory-photo-preview__image" src="${esc(photoData)}" alt="">`;
  return `<span class="inventory-photo-preview__fallback"><i data-lucide="image" aria-hidden="true"></i></span>`;
}

/**
 * Baut Titel, Markup und Verdrahtung des Gegenstands-Formulars in einem
 * Stueck. Eigene Funktion, weil dasselbe Formular an zwei Stellen entsteht:
 * im regulaeren Modal (Neuanlage/Bearbeiten ueber den Listen-Klick) und
 * nachtraeglich gemountet im Formular-Pane der Detailansicht (Task 5).
 * Gleiches Muster wie public/pages/contacts.js#buildContactForm.
 *
 * @returns {{title: string, content: string, wire: (panel: HTMLElement) => void}}
 */
export function buildItemForm({ mode, item = null }) {
  const isEdit = mode === 'edit';
  // Verknuepfte Buchungen kommen aus dem Budget: ohne dessen Leserecht liefert
  // der Server keine und antwortet auf jedes Nachschlagen mit 404. Abschnitt
  // und Knoepfe fallen dann weg - "keine verknuepften Buchungen" waere falsch,
  // und "Buchung hinzufuegen" endete im Fehler (Regel 1 in
  // utils/module-access.js, Muster wie attachmentDetailEntries()).
  const showsBookings = pathAccess('/budget') !== 'none';
  let pickedBooking = null; // nur im Anlegen-Fluss: {entry, role:'purchase'} vor dem Speichern
  let photoData = isEdit && item.photo_data ? item.photo_data : null;

  const categoryOptions = categoryOptionsHtml(state.categories);
  // Derselbe Helfer baut die Auswahl neu, wenn der gewaehlte Ort beim
  // Speichern weg ist (#1909).
  const locationOptions = locationOptionsHtml();
  const conditionOptions = CONDITIONS.map((c) => `<option value="${c}">${esc(t(`inventory.condition${c.charAt(0).toUpperCase()}${c.slice(1)}`))}</option>`).join('');
  const statusOptions = STATUSES.map((s) => `<option value="${s}">${esc(t(`inventory.status${s.charAt(0).toUpperCase()}${s.slice(1)}`))}</option>`).join('');
  const documentCategoryOptions = DOCUMENT_CATEGORIES
    .map((c) => `<option value="${c}" ${c === 'warranty' ? 'selected' : ''}>${esc(t(`documents.category.${c}`))}</option>`).join('');

  const content = `
      <div class="form-group">
        <label class="form-label" for="inv-name">${esc(t('common.nameLabel'))}${REQUIRED_MARK}</label>
        <input id="inv-name" class="form-input" type="text" required placeholder="${esc(t('inventory.namePlaceholder'))}">
      </div>
      <div class="form-pair form-pair--wide">
        <div class="form-group">
          <label class="form-label" for="inv-category">${esc(t('inventory.categoryLabel'))}</label>
          <select id="inv-category" class="form-input">${categoryOptions}</select>
        </div>
        <div class="form-group">
          <label class="form-label" for="inv-location">${esc(t('inventory.locationLabel'))}</label>
          <select id="inv-location" class="form-input">${locationOptions}</select>
        </div>
      </div>
      <div class="form-group">
        <label class="form-label" for="inv-status">${esc(t('inventory.statusLabel'))}</label>
        <select id="inv-status" class="form-input">${statusOptions}</select>
      </div>
      ${isEdit && showsBookings ? `
      <div class="form-group">
        <span class="form-label">${esc(t('inventory.linkedBookingsLabel'))}</span>
        <div class="inventory-linked-entries" data-linked-entries></div>
        <button class="btn btn--secondary btn--sm" type="button" data-action="add-booking">
          <i data-lucide="plus" aria-hidden="true"></i> ${esc(t('inventory.addBooking'))}
        </button>
      </div>` : ''}
      ${/* SELTENES HINTER „WEITERE ANGABEN" (Critique 2026-10-16, D4). Der
           Dialog zeigte bis zu 22 Felder; vorn stehen jetzt Name, Kategorie,
           Ort und Status (beim Bearbeiten dazu die verknuepften Buchungen).
           Kauf, Garantie, Foto und Dokumente stehen dahinter, und die zweite
           Zeile des Aufklappers nennt sie, damit man sie findet. */ ''}
      ${advancedSection(`
        <div class="form-pair form-pair--wide">
          <div class="form-group">
            <label class="form-label" for="inv-purchase-date">${esc(t('inventory.purchaseDateLabel'))}</label>
            <yuvomi-datepicker id="inv-purchase-date" type="date"
                               value="${esc(isEdit && item.purchase_date ? item.purchase_date : '')}"></yuvomi-datepicker>
          </div>
          ${canSeeInventoryPrices() ? `<div class="form-group">
            <label class="form-label" for="inv-purchase-price">${esc(t('inventory.purchasePriceLabel'))}</label>
            <input id="inv-purchase-price" class="form-input"${amountInputAttrs(itemCurrency(item))}>
          </div>` : ''}
        </div>
        ${!isEdit && showsBookings ? `
        <div class="form-group">
          <button class="btn btn--secondary btn--sm" type="button" data-action="link-booking">
            <i data-lucide="link" aria-hidden="true"></i> ${esc(t('inventory.linkBooking'))}
          </button>
          <div data-picked-booking-chip hidden></div>
        </div>` : ''}
        <div class="form-group">
          <span class="form-label">${esc(t('inventory.photoLabel'))}</span>
          <div class="inventory-photo-wrap">
            <button type="button" class="inventory-photo-editor" id="inv-photo-preview" aria-label="${esc(t('inventory.photoLabel'))}">
              ${photoPreviewHtml(photoData)}
            </button>
            <input class="sr-only" id="inv-photo" type="file" accept="image/png,image/jpeg,image/webp"
                   aria-label="${esc(t('inventory.photoLabel'))}" tabindex="-1">
            <div class="inventory-photo-actions">
              <button type="button" class="inventory-photo-action" id="inv-photo-edit"
                      aria-label="${esc(t('inventory.photoLabel'))}" title="${esc(t('inventory.photoLabel'))}">
                <i data-lucide="pencil" aria-hidden="true"></i>
              </button>
              <button type="button" class="inventory-photo-action inventory-photo-action--danger" id="inv-remove-photo"
                      aria-label="${esc(t('inventory.removePhoto'))}" title="${esc(t('inventory.removePhoto'))}">
                <i data-lucide="trash-2" aria-hidden="true"></i>
              </button>
            </div>
          </div>
        </div>
        <div class="form-pair form-pair--wide">
          <div class="form-group">
            <label class="form-label" for="inv-brand">${esc(t('inventory.brandLabel'))}</label>
            <input id="inv-brand" class="form-input" type="text">
          </div>
          <div class="form-group">
            <label class="form-label" for="inv-model">${esc(t('inventory.modelLabel'))}</label>
            <input id="inv-model" class="form-input" type="text">
          </div>
        </div>
        <div class="form-pair form-pair--wide">
          <div class="form-group">
            <label class="form-label" for="inv-serial">${esc(t('inventory.serialNumberLabel'))}</label>
            <input id="inv-serial" class="form-input" type="text">
          </div>
          <div class="form-group">
            <label class="form-label" for="inv-vendor">${esc(t('inventory.vendorLabel'))}</label>
            <input id="inv-vendor" class="form-input" type="text">
          </div>
          <div class="form-group">
            <label class="form-label" for="inv-account">${esc(t('inventory.accountUsernameLabel'))}</label>
            <input id="inv-account" class="form-input" type="text" maxlength="200"
                   autocomplete="off" spellcheck="false">
            <p class="form-hint">${esc(t('inventory.accountUsernameHint'))}</p>
          </div>
        </div>
        <div class="form-pair form-pair--wide">
          <div class="form-group">
            <label class="form-label" for="inv-warranty">${esc(t('inventory.warrantyMonthsLabel'))}</label>
            <input id="inv-warranty" class="form-input" type="number" min="0" max="600" step="1" inputmode="numeric">
            <p class="inventory-warranty-status" id="inv-warranty-status" hidden></p>
          </div>
          <div class="form-group">
            <label class="form-label" for="inv-condition">${esc(t('inventory.conditionLabel'))}</label>
            <select id="inv-condition" class="form-input">${conditionOptions}</select>
          </div>
        </div>
        <div class="form-pair form-pair--wide" id="inv-odometer-group" ${categoryTracksOdometer(isEdit ? item.category : 'other') ? '' : 'hidden'}>
          <div class="form-group">
            <label class="form-label" for="inv-odometer">${esc(t('inventory.odometerLabel'))}</label>
            <input id="inv-odometer" class="form-input" type="number" min="0" step="1" inputmode="numeric">
          </div>
          <div class="form-group">
            <label class="form-label" for="inv-odometer-unit">${esc(t('inventory.odometerUnitLabel'))}</label>
            <select id="inv-odometer-unit" class="form-input">
              <option value="km">${esc(t('inventory.odometerUnitKm'))}</option>
              <option value="mi">${esc(t('inventory.odometerUnitMi'))}</option>
            </select>
          </div>
          <div class="form-group">
            <label class="form-label" for="inv-odometer-on">${esc(t('inventory.odometerOnLabel'))}</label>
            <yuvomi-datepicker id="inv-odometer-on" type="date"
                               value="${esc(isEdit && item.odometer_on ? item.odometer_on : '')}"></yuvomi-datepicker>
          </div>
        </div>
        <div class="form-group">
          <span class="form-label">${esc(t('inventory.trackedDatesLabel'))}</span>
          <p class="inventory-tracked-dates-hint">${esc(t('inventory.trackedDatesHint'))}</p>
          <div class="inventory-tracked-dates-rows" id="inv-tracked-dates-rows">
            ${(isEdit ? (item.tracked_dates || []) : []).map(trackedDateRowHtml).join('')}
          </div>
          <button type="button" class="btn btn--secondary btn--sm" id="inv-tracked-dates-add">
            <i data-lucide="plus" aria-hidden="true"></i> ${esc(t('inventory.addTrackedDate'))}
          </button>
        </div>
        <div class="form-group">
          <label class="form-label" for="inv-notes">${esc(t('inventory.notesLabel'))}</label>
          <textarea id="inv-notes" class="form-input" rows="3" placeholder="${esc(t('inventory.notesPlaceholder'))}"></textarea>
        </div>
        <div class="form-group">
          <label class="form-label" for="inv-attachment-category">${esc(t('inventory.attachmentCategoryLabel'))}</label>
          <select id="inv-attachment-category" class="form-input">${documentCategoryOptions}</select>
        </div>
        ${renderDocumentAttachField({
          attachments: isEdit ? (item.attachments || []) : [],
          label: t('inventory.attachmentsLabel'),
          hint: t('inventory.attachmentsHint'),
        })}`,
      {
        label: t('modal.moreDetails'),
        hint: t('inventory.moreDetailsHint'),
        open: isEdit && (!!item.brand || !!item.model || !!item.serial_number || !!item.notes
          || !!item.photo_data || (item.attachments?.length ?? 0) > 0
          // Kilometerstand auf einen Blick zeigen: entweder schon gesetzt,
          // oder die Kategorie, fuer die er am haeufigsten gebraucht wird.
          || item.odometer != null || categoryTracksOdometer(item.category)),
      })}
      <div class="modal-panel__footer modal-panel__footer--plain">
        ${isEdit ? `<button type="button" class="btn btn--danger-outline" id="inv-delete"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${esc(t('common.delete'))}</button>` : ''}
        <button type="button" class="btn btn--secondary" data-action="close-modal">${esc(t('common.cancel'))}</button>
        <button type="button" class="btn btn--primary" id="inv-save">${esc(isEdit ? t('common.save') : t('common.add'))}</button>
      </div>`;

  function wire(panel) {
    panel.querySelector('#inv-name').value = isEdit ? item.name : '';
    panel.querySelector('#inv-category').value = isEdit ? item.category : 'other';
    panel.querySelector('#inv-location').value = isEdit && item.location_id ? String(item.location_id) : '';
    const priceField = panel.querySelector('#inv-purchase-price');
    if (priceField) priceField.value = isEdit && item.purchase_price != null ? amountToInput(item.purchase_price, itemCurrency(item)) : '';
    panel.querySelector('#inv-status').value = isEdit ? item.status : 'active';
    panel.querySelector('#inv-brand').value = isEdit && item.brand ? item.brand : '';
    panel.querySelector('#inv-model').value = isEdit && item.model ? item.model : '';
    panel.querySelector('#inv-serial').value = isEdit && item.serial_number ? item.serial_number : '';
    panel.querySelector('#inv-vendor').value = isEdit && item.vendor ? item.vendor : '';
    panel.querySelector('#inv-account').value = isEdit && item.account_username ? item.account_username : '';
    panel.querySelector('#inv-warranty').value = isEdit && item.warranty_months != null ? String(item.warranty_months) : '';
    panel.querySelector('#inv-condition').value = isEdit ? item.condition : 'good';
    panel.querySelector('#inv-notes').value = isEdit && item.notes ? item.notes : '';
    panel.querySelector('#inv-odometer').value = isEdit && item.odometer != null ? String(item.odometer) : '';
    panel.querySelector('#inv-odometer-unit').value = isEdit && item.odometer_unit ? item.odometer_unit : 'km';

    // Kilometerstand ist auf odometer-tragende Kategorien begrenzt (per
    // Voreinstellung nur "Fahrzeuge", Nutzer-Entscheidung 2026-09-17) - andere
    // Gegenstandsarten brauchen keinen Kilometerstand, und ein Kategoriewechsel
    // weg davon blendet die Gruppe wieder aus (saveItem() sendet dann ohnehin
    // null, siehe dort).
    const odometerGroup = panel.querySelector('#inv-odometer-group');
    panel.querySelector('#inv-category').addEventListener('change', (e) => {
      odometerGroup.hidden = !categoryTracksOdometer(e.target.value);
    });

    updateWarrantyStatus(panel);
    panel.querySelector('#inv-purchase-date').addEventListener('input', () => updateWarrantyStatus(panel));
    panel.querySelector('#inv-warranty').addEventListener('input', () => updateWarrantyStatus(panel));

    wireTrackedDateRows(panel);

    const photoPreview = panel.querySelector('#inv-photo-preview');
    const photoInput = panel.querySelector('#inv-photo');
    const renderPhotoPreview = () => {
      photoPreview.replaceChildren();
      photoPreview.insertAdjacentHTML('beforeend', photoPreviewHtml(photoData));
      if (window.lucide) window.lucide.createIcons({ el: photoPreview });
    };
    photoPreview?.addEventListener('click', () => photoInput?.click());
    panel.querySelector('#inv-photo-edit')?.addEventListener('click', () => photoInput?.click());
    photoInput?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      // Sofort zurücksetzen: ohne Reset feuert dieselbe Datei kein zweites
      // `change`-Event - nach einem abgebrochenen Zuschnitt ließe sie sich
      // nicht erneut wählen.
      e.target.value = '';
      let ImageProblemType = null;
      try {
        const { pickCroppedImage, ImageProblem } = await import('/utils/avatar-crop.js');
        ImageProblemType = ImageProblem;
        const cropped = await pickCroppedImage(file, {
          // Nur der Ergebnis-Text ist inventarspezifisch: „Profilbild" wäre
          // für ein Gegenstandsfoto die falsche Vokabel.
          messageKeys: { dataTooLarge: 'inventory.photoTooLarge' },
        });
        // Abgebrochener Zuschnitt: das bisherige Foto bleibt stehen.
        if (cropped === undefined) return;
        photoData = cropped;
        renderPhotoPreview();
      } catch (err) {
        // Die Pruefung des Bildes sagt ihren Satz; jeder andere Wurf den
        // allgemeinen, nie seinen eigenen, unuebersetzten Text (#1909).
        window.yuvomi?.showToast(
          ImageProblemType && err instanceof ImageProblemType ? err.sentence : t('common.errorGeneric'),
          'danger',
        );
      }
    });
    panel.querySelector('#inv-remove-photo')?.addEventListener('click', () => {
      photoData = null;
      if (photoInput) photoInput.value = '';
      renderPhotoPreview();
    });

    wireBlurValidation(panel);
    const attachments = bindDocumentAttachField(panel, {
      category: () => panel.querySelector('#inv-attachment-category').value,
      folderKey: 'inventory',
      folderName: t('documents.inventoryFolder'),
      documentName: (file) => t('inventory.attachmentDocumentName', {
        name: panel.querySelector('#inv-name').value.trim() || file.name,
      }),
    });
    if (showsBookings && isEdit) {
      renderLinkedEntries(panel, item);
      panel.querySelector('[data-action="add-booking"]').addEventListener('click', async () => {
        const picked = await openBookingPicker(panel, {
          includeRole: true,
          initialMonth: item.purchase_date ? item.purchase_date.slice(0, 7) : undefined,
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
          window.yuvomi?.showToast(errorSentence(err), 'danger');
          await closeIfItemGone(err, item.id, owner, dialog);
        }
      });
      panel.querySelector('[data-linked-entries]').addEventListener('click', async (event) => {
        const button = event.target.closest('[data-remove-entry]');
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
          window.yuvomi?.showToast(errorSentence(err), 'danger');
          await closeIfItemGone(err, item.id, owner, dialog);
        }
      });
    } else if (showsBookings) {
      panel.querySelector('[data-action="link-booking"]').addEventListener('click', async () => {
        const picked = await openBookingPicker(panel, { includeRole: false });
        if (!picked) return;
        pickedBooking = picked;
        const chip = panel.querySelector('[data-picked-booking-chip]');
        chip.hidden = false;
        chip.replaceChildren();
        chip.insertAdjacentHTML('beforeend', `
          <span class="inventory-picked-booking-chip">
            ${esc(t('inventory.pendingBookingLabel', { title: picked.entry.title }))}
            <button type="button" data-clear-picked-booking
                    aria-label="${esc(t('inventory.removeBookingAction', { title: picked.entry.title }))}">
              <i data-lucide="x" aria-hidden="true"></i>
            </button>
          </span>`);
        chip.querySelector('[data-clear-picked-booking]').addEventListener('click', () => {
          pickedBooking = null;
          chip.hidden = true;
          chip.replaceChildren();
        });
        if (window.lucide) window.lucide.createIcons({ el: chip });
        const priceInput = panel.querySelector('#inv-purchase-price');
        if (priceInput && !priceInput.value.trim()) priceInput.value = amountToInput(Math.abs(picked.entry.amount), itemCurrency(item));
      });
    }

    panel.querySelector('#inv-save').addEventListener('click', () => saveItem(panel, mode, item, attachments, pickedBooking, photoData));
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

  // EIN NOMEN FUER BEIDE WEGE (R22, a4 P3): angelegt wird ein "Gegenstand",
  // bearbeitet wurde ein "Artikel" (`common.editItem`, das Wort des Einkaufs).
  return { title: isEdit ? t('inventory.editItem') : t('inventory.addItem'), content, wire };
}

export function openItemModal(mode, item = null) {
  // DER EINE RIEGEL: jeder Anlege- und Bearbeitungsweg endet hier - FAB,
  // Leerzustand, Tastenkuerzel „n" (klickt den FAB), Enter auf der Zeile und
  // „Bearbeiten" aus der Detailspalte.
  if (readOnly()) return;
  if (mode === 'edit' && !mayChangeItem(item)) return;
  const form = buildItemForm({ mode, item });
  // Anlegen: Buehne zuerst, Felder nach dem ersten Bild (modal.js `staged`, R21 a6).
  openSharedModal({ title: form.title, size: 'md', content: form.content, onSave: form.wire, staged: mode === 'create' });
}
