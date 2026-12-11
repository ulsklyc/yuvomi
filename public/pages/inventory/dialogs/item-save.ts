/**
 * Saving the item form, and the ways out when the item or its location is gone.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { closeModal as closeSharedModal, reportFieldError, refocusAfterRender, captureModalContext } from '/components/modal.js';
import { errorSentence } from '/utils/friendly-error.js';
import { parseAmountInput } from '/utils/money.js';
import { amountFieldError } from '/utils/amount-field.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';
import { inventoryState } from '../state.ts';
import { readOnly, itemCurrency, categoryTracksOdometer, locationOptionsHtml } from '../common.ts';
import { loadItems, loadLocations } from '../data.ts';
import { renderList, updateAttentionBadge, applyGone } from '../views/list.ts';
import { collectTrackedDates } from './tracked-dates.ts';


export async function saveItem(panel, mode, item, attachments, pickedBooking, photoData) {
  if (readOnly()) return;
  const saveBtn = panel.querySelector('#inv-save');
  const nameInput = panel.querySelector('#inv-name');
  const name = nameInput.value.trim();
  if (!name) { reportFieldError(nameInput, t('common.nameRequired')); return; }

  // Der Kaufpreis als TEXT (D1): "1.200" unter de ist abgewiesen und benannt,
  // nie still 1,2. 0 ist erlaubt (Geschenk), leer heisst "kein Preis".
  // Ohne Preisrecht (R23) steht das Feld nicht da; der Server laesst den
  // gespeicherten Preis dann stehen.
  const priceInput = panel.querySelector('#inv-purchase-price');
  const priceProblem = priceInput ? amountFieldError(priceInput, itemCurrency(item), {
    sign: 'nonNegative', original: item?.purchase_price ?? null, originalCurrency: item?.currency ?? null,
  }) : null;
  if (priceProblem) { reportFieldError(...priceProblem); return; }
  const warrantyRaw = panel.querySelector('#inv-warranty').value.trim();
  const category = panel.querySelector('#inv-category').value;
  // Kilometerstand ist auf odometer-tragende Kategorien begrenzt - unabhaengig
  // vom (bei anderen Kategorien versteckten) Feldinhalt zaehlt hier nur die
  // aktuelle Kategorie, sonst ueberlebte ein vor dem Kategoriewechsel
  // eingetragener Wert unsichtbar.
  const odometerRaw = categoryTracksOdometer(category) ? panel.querySelector('#inv-odometer').value.trim() : '';

  const payload = {
    name,
    category,
    // Die Orts-ID als Zahl (#2810); Ziffern-Text nimmt der Server nur noch als Altform.
    location_id: Number(panel.querySelector('#inv-location').value) || null,
    purchase_date: panel.querySelector('#inv-purchase-date').value || null,
    ...(priceInput ? { purchase_price: parseAmountInput(priceInput.value) } : {}),
    status: panel.querySelector('#inv-status').value,
    brand: panel.querySelector('#inv-brand').value.trim() || null,
    model: panel.querySelector('#inv-model').value.trim() || null,
    serial_number: panel.querySelector('#inv-serial').value.trim() || null,
    vendor: panel.querySelector('#inv-vendor').value.trim() || null,
    account_username: panel.querySelector('#inv-account').value.trim() || null,
    warranty_months: warrantyRaw === '' ? null : Number(warrantyRaw),
    condition: panel.querySelector('#inv-condition').value,
    notes: panel.querySelector('#inv-notes').value.trim() || null,
    tracked_dates: collectTrackedDates(panel),
    photo_data: photoData,
    odometer: odometerRaw === '' ? null : Number(odometerRaw),
    odometer_unit: odometerRaw === '' ? null : panel.querySelector('#inv-odometer-unit').value,
    odometer_on: categoryTracksOdometer(category) ? (panel.querySelector('#inv-odometer-on').value || null) : null,
  };

  saveBtn.disabled = true;
  const owner = inventoryState._container;
  const dialog = captureModalContext();
  try {
    if (attachments) payload.attachment_document_ids = await attachments.commit();
    if (pickedBooking) payload.entry_id = pickedBooking.entry.id;
    if (mode === 'create') await api.post('/inventory/items', payload);
    else await api.put(`/inventory/items/${item.id}`, payload);
    await reloadAfterSave(() => loadItems());
    // Nur dieser Dialog, nicht einer, der waehrend der Anfrage aufgegangen
    // ist (#1997).
    closeSharedModal({ force: true, context: dialog });
    renderList({ repaint: true, motion: true });
    updateAttentionBadge();
    window.yuvomi?.showToast(mode === 'create' ? t('inventory.created') : t('inventory.updated'), 'success');
  } catch (err) {
    saveBtn.disabled = false;
    window.yuvomi?.showToast(errorSentence(err), 'danger');
    const reason = err?.data?.reason;
    if (reason === 'inventory_selected_location_not_found') {
      // Der gewaehlte Ort ist weg (#1909): das Formular bleibt offen und bietet
      // die aktuellen Orte an - mit demselben Helfer wie beim Oeffnen.
      await offerCurrentLocations(panel);
    } else if (reason === 'inventory_booking_not_found') {
      // Die vorgemerkte Buchung ist weg: die Vormerkung faellt, der Rest des
      // Formulars bleibt stehen.
      panel.querySelector('[data-clear-picked-booking]')?.click();
    } else if (mode !== 'create') {
      await closeIfItemGone(err, item.id, owner, dialog);
    }
  }
}

/**
 * Das Formular gehoert zu einem Gegenstand, den es nicht mehr gibt (#1909):
 * es geht zu, solange es noch das offene ist, und der Gegenstand faellt aus
 * der Liste.
 */
export async function closeIfItemGone(err, itemId, owner, dialog) {
  if (err?.data?.reason !== 'inventory_item_not_found') return;
  closeSharedModal({ force: true, context: dialog });
  await applyGone(err, itemId, owner);
  refocusAfterRender();
}

/** Die Orte frisch holen und die Auswahl im offenen Formular neu bauen. */
async function offerCurrentLocations(panel) {
  try {
    await loadLocations();
  } catch {
    return;
  }
  const select = panel.querySelector('#inv-location');
  if (!select) return;
  select.replaceChildren();
  select.insertAdjacentHTML('beforeend', locationOptionsHtml());
  select.value = '';
  select.focus();
}
