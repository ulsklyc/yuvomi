/**
 * Saving the item form, and the ways out when the item or its location is gone.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { closeModal as closeSharedModal, captureModalContext } from '/components/modal/index.ts';
import { reportFieldError } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { parseAmountInput } from '/utils/money.ts';
import { amountFieldError } from '/utils/amount-field.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import type { bindDocumentAttachField } from '/components/document-attach.ts';
import { draw } from '/utils/lit-draw.ts';
import { showToast } from '/utils/toast-show.ts';
import { inventoryState } from '../state.ts';
import { readOnly, itemCurrency, categoryTracksOdometer, locationOptions } from '../common.ts';
import { loadItems, loadLocations } from '../data.ts';
import { renderList, updateAttentionBadge, applyGone } from '../views/list.ts';
import { collectTrackedDates } from './tracked-dates.ts';
import type { InventoryItem, PickedBooking } from '../types.ts';

/** The attachment field of the form (components/document-attach.ts#bindDocumentAttachField). */
type AttachmentField = NonNullable<ReturnType<typeof bindDocumentAttachField>>;

/** The value of a field of the form. */
function valueOf(panel: ParentNode, selector: string): string {
  return panel.querySelector<HTMLInputElement>(selector)!.value;
}

export async function saveItem(
  panel: HTMLElement, mode: 'create' | 'edit', item: InventoryItem | null,
  attachments: AttachmentField | null, pickedBooking: PickedBooking | null, photoData: string | null,
) {
  if (readOnly()) return;
  const saveBtn = panel.querySelector<HTMLButtonElement>('#inv-save')!;
  const nameInput = panel.querySelector<HTMLInputElement>('#inv-name')!;
  const name = nameInput.value.trim();
  if (!name) { reportFieldError(nameInput, t('common.nameRequired')); return; }

  // Der Kaufpreis als TEXT (D1): "1.200" unter de ist abgewiesen und benannt,
  // nie still 1,2. 0 ist erlaubt (Geschenk), leer heisst "kein Preis".
  // Ohne Preisrecht (R23) steht das Feld nicht da; der Server laesst den
  // gespeicherten Preis dann stehen.
  const priceInput = panel.querySelector<HTMLInputElement>('#inv-purchase-price');
  const priceProblem = priceInput ? amountFieldError(priceInput, itemCurrency(item), {
    sign: 'nonNegative', original: item?.purchase_price ?? null, originalCurrency: item?.currency ?? null,
  }) : null;
  if (priceProblem) { reportFieldError(...priceProblem); return; }
  const warrantyRaw = valueOf(panel, '#inv-warranty').trim();
  const category = valueOf(panel, '#inv-category');
  // Kilometerstand ist auf odometer-tragende Kategorien begrenzt - unabhaengig
  // vom (bei anderen Kategorien versteckten) Feldinhalt zaehlt hier nur die
  // aktuelle Kategorie, sonst ueberlebte ein vor dem Kategoriewechsel
  // eingetragener Wert unsichtbar.
  const odometerRaw = categoryTracksOdometer(category) ? valueOf(panel, '#inv-odometer').trim() : '';

  const payload: Record<string, unknown> = {
    name,
    category,
    // Die Orts-ID als Zahl (#2810); Ziffern-Text nimmt der Server nur noch als Altform.
    location_id: Number(valueOf(panel, '#inv-location')) || null,
    purchase_date: valueOf(panel, '#inv-purchase-date') || null,
    ...(priceInput ? { purchase_price: parseAmountInput(priceInput.value) } : {}),
    status: valueOf(panel, '#inv-status'),
    brand: valueOf(panel, '#inv-brand').trim() || null,
    model: valueOf(panel, '#inv-model').trim() || null,
    serial_number: valueOf(panel, '#inv-serial').trim() || null,
    vendor: valueOf(panel, '#inv-vendor').trim() || null,
    account_username: valueOf(panel, '#inv-account').trim() || null,
    warranty_months: warrantyRaw === '' ? null : Number(warrantyRaw),
    condition: valueOf(panel, '#inv-condition'),
    notes: valueOf(panel, '#inv-notes').trim() || null,
    tracked_dates: collectTrackedDates(panel),
    photo_data: photoData,
    odometer: odometerRaw === '' ? null : Number(odometerRaw),
    odometer_unit: odometerRaw === '' ? null : valueOf(panel, '#inv-odometer-unit'),
    odometer_on: categoryTracksOdometer(category) ? (valueOf(panel, '#inv-odometer-on') || null) : null,
  };

  saveBtn.disabled = true;
  const owner = inventoryState._container;
  const dialog = captureModalContext();
  try {
    if (attachments) payload.attachment_document_ids = await attachments.commit();
    if (pickedBooking) payload.entry_id = pickedBooking.entry.id;
    if (mode === 'create') await api.post('/inventory/items', payload);
    else await api.put(`/inventory/items/${item!.id}`, payload);
    await reloadAfterSave(() => loadItems());
    // Nur dieser Dialog, nicht einer, der waehrend der Anfrage aufgegangen
    // ist (#1997).
    closeSharedModal({ force: true, context: dialog });
    renderList({ repaint: true, motion: true });
    updateAttentionBadge();
    showToast(mode === 'create' ? t('inventory.created') : t('inventory.updated'), 'success');
  } catch (err) {
    saveBtn.disabled = false;
    showToast(errorSentence(err), 'danger');
    const reason = (err as { data?: { reason?: string } })?.data?.reason;
    if (reason === 'inventory_selected_location_not_found') {
      // Der gewaehlte Ort ist weg (#1909): das Formular bleibt offen und bietet
      // die aktuellen Orte an - mit demselben Helfer wie beim Oeffnen.
      await offerCurrentLocations(panel);
    } else if (reason === 'inventory_booking_not_found') {
      // Die vorgemerkte Buchung ist weg: die Vormerkung faellt, der Rest des
      // Formulars bleibt stehen.
      panel.querySelector<HTMLElement>('[data-clear-picked-booking]')?.click();
    } else if (mode !== 'create') {
      await closeIfItemGone(err, item!.id, owner, dialog);
    }
  }
}

/**
 * Das Formular gehoert zu einem Gegenstand, den es nicht mehr gibt (#1909):
 * es geht zu, solange es noch das offene ist, und der Gegenstand faellt aus
 * der Liste.
 */
export async function closeIfItemGone(err: unknown, itemId: number, owner: HTMLElement | null, dialog: ReturnType<typeof captureModalContext>) {
  if ((err as { data?: { reason?: string } })?.data?.reason !== 'inventory_item_not_found') return;
  closeSharedModal({ force: true, context: dialog });
  await applyGone(err as Parameters<typeof applyGone>[0], itemId, owner);
  refocusAfterRender();
}

/** Die Orte frisch holen und die Auswahl im offenen Formular neu bauen. */
async function offerCurrentLocations(panel: HTMLElement) {
  try {
    await loadLocations();
  } catch {
    return;
  }
  const select = panel.querySelector<HTMLSelectElement>('#inv-location');
  if (!select) return;
  draw(select, locationOptions());
  select.value = '';
  select.focus();
}
