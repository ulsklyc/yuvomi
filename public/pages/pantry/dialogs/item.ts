/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t, parseDateInput } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { todayKey } from '/shared/date.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { draw, foreign, type Markup } from '/utils/lit-draw.ts';
import { advancedSectionMarkup } from '/utils/fold-markup.ts';
import { readRowHtml } from '/utils/read-row.ts';
import { openModal as openSharedModal, closeModal as closeSharedModal, captureModalContext } from '/components/modal/index.ts';
import { wireBlurValidation, reportFieldError } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { mayWritePath } from '/utils/module-access.ts';
import { DEFAULT_CATEGORY_NAME, categoryLabel } from '/utils/shopping-categories.ts';
import { locationLabel } from '/utils/pantry-locations.ts';
import { iconOrFallback } from '/utils/lucide-icons.ts';
import { PANTRY_UNITS, normalizePantryQuantity, pantryQuantityLabel } from '/shared/pantry-units.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { pantryHooks, state } from '../state.ts';
import { withIntent, formatQuantity, unitLabel } from '../format.ts';
import { readOnly } from '../common.ts';
import { loadPantry } from '../data.ts';
import { renderFilters } from '../views/filters.ts';
import { removeItem } from '../delete.ts';
import { switchToTake } from './take.ts';
import { createChoice } from './new-choice.ts';
import type { PantryItem, PantryItemPayload } from '../types.ts';

// --------------------------------------------------------
// Artikel-Formular
// --------------------------------------------------------

/**
 * Der Artikel bei `pantry: read`: Leseansicht, sonst nichts (Regel 9, Bauart
 * `openItemReadModal()` in shopping.js und `openNoteReadModal()` in notes.js).
 * Alles, was der Bearbeiten-Dialog zeigt - Menge mit Einheit, Lagerort,
 * Kategorie, MHD, Mindestbestand, Notiz -, als Wert statt als Eingabe; der Name
 * steht im Titel. Kategorie, Mindestbestand und Notiz stehen NUR im Editor, die
 * Zeile zeigt sie nie. Kein Fusszeilen-Knopf, das X schliesst.
 */
export function itemReadMarkup(item: PantryItem): Markup {
  const amount = (value: number | string) => pantryQuantityLabel(Number(value) || 0, item.unit, { t, formatNumber: formatQuantity });
  return html`
    <div class="pantry-item-read detail-view" data-view="read" data-item-id="${item.id}">
      <div class="detail-view__rows">
        ${foreign(readRowHtml({ icon: 'hash', label: t('pantry.quantityLabel'), value: amount(item.quantity) }))}
        ${foreign(readRowHtml({ icon: iconOrFallback(item.location_icon, 'map-pin'), label: t('pantry.locationLabel'), value: item.location_name ? locationLabel(item.location_name) : t('pantry.unlocated') }))}
        ${foreign(readRowHtml({ icon: 'tag', label: t('pantry.categoryLabel'), value: item.category ? categoryLabel(item.category) : '' }))}
        ${foreign(readRowHtml({ icon: 'calendar', label: t('pantry.expiresLabel'), value: item.expires_on ? dateText(item.expires_on) : '' }))}
        ${foreign(readRowHtml({ icon: 'shopping-basket', label: t('pantry.purchasedLabel'), value: item.purchased_on ? dateText(item.purchased_on) : '' }))}
        ${foreign(readRowHtml({ icon: 'triangle-alert', label: t('pantry.minQuantityLabel'), value: item.min_quantity != null ? amount(item.min_quantity) : '' }))}
        ${foreign(readRowHtml({ icon: 'align-left', label: t('pantry.notesLabel'), value: item.notes || '', multiline: true }))}
      </div>
    </div>`;
}

export function openItemReadModal(item: PantryItem) {
  openSharedModal({
    title: item.name,
    size: 'md',
    mount: (body: HTMLElement) => draw(body, itemReadMarkup(item)),
  });
}

export function openItemModal(mode: 'create' | 'edit', item: PantryItem | null = null) {
  const isEdit = mode === 'edit';
  // Der Riegel steht VOR jeder Vorbereitung, und er steht HIER, weil Liste,
  // FAB und Leerzustand alle diesen Weg nehmen: bei `read` geht
  // fuer einen Artikel die Leseansicht auf, und Anlegen gibt es nicht. Den FAB
  // blendet CSS aus (html[data-module-readonly]) - ausgeblendet ist nicht
  // unerreichbar.
  if (readOnly()) {
    if (isEdit && item) openItemReadModal(withIntent(item));
    return;
  }
  // Der Dialog zeigt den Artikel, wie ihn die Zeile zeigt: mit der Absicht
  // eines Stepper-Schritts, dessen PATCH noch im Entprell-Fenster steht. Aus
  // dem nackten Serverstand gefuellt stuende dort die alte Menge, und wer dann
  // ein anderes Feld speichert, schriebe sie per PUT zurueck - der Schritt
  // waere still verloren. Hier statt beim Aufrufer, damit jeder Weg in den
  // Dialog es mitnimmt.
  if (isEdit) item = withIntent(item!);
  const locations = state.locations;
  const categories = state.categories;

  const unitOptions = PANTRY_UNITS.map((unit: string) => html`<option value="${unit}">${unitLabel(unit)}</option>`);
  const locationOptions = locations.map((loc) => html`<option value="${loc.id}">${locationLabel(loc.name)}</option>`);
  const categoryOptions = categories.map((cat) => html`<option value="${cat.name}">${categoryLabel(cat.name)}</option>`);

  openSharedModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('common.editItem') : t('pantry.addItem'),
    size: 'md',
    // Die Zeile antippen holt am Finger keine Tastatur (R23 D13, R24 S9).
    initialFocus: isEdit ? 'edit' : 'first-field',
    mount: (body: HTMLElement) => draw(body, html`
      <div class="form-group">
        <label class="form-label" for="pantry-name">${t('common.nameLabel')}${foreign(REQUIRED_MARK)}</label>
        <input id="pantry-name" class="form-input" type="text" required
               placeholder="${t('pantry.namePlaceholder')}">
      </div>
      <div class="form-pair">
        <div class="form-group">
          <label class="form-label" for="pantry-quantity">${t('pantry.quantityLabel')}</label>
          <input id="pantry-quantity" class="form-input" type="number" min="0" step="any" inputmode="decimal">
        </div>
        <div class="form-group">
          <label class="form-label" for="pantry-unit">${t('pantry.unitLabel')}</label>
          <select id="pantry-unit" class="form-input">${unitOptions}</select>
        </div>
      </div>
      ${isEdit && Number(item?.quantity) > 0 ? html`<button type="button" class="btn btn--secondary btn--sm pantry-form__take" id="pantry-take">
        <i data-lucide="circle-minus" class="icon-sm" aria-hidden="true"></i>${t('pantry.takeAmount')}
      </button>` : nothing}
      <div class="form-pair">
        <div class="form-group">
          <label class="form-label" for="pantry-location">${t('pantry.locationLabel')}</label>
          <select id="pantry-location" class="form-input"><option value="">${t('pantry.unlocated')}</option>${locationOptions}</select>
          <button type="button" class="btn btn--secondary btn--sm pantry-form__new" id="pantry-new-location">
            <i data-lucide="plus" class="icon-sm" aria-hidden="true"></i>${t('pantry.addLocation')}
          </button>
        </div>
        <div class="form-group">
          <label class="form-label" for="pantry-category">${t('pantry.categoryLabel')}</label>
          <select id="pantry-category" class="form-input">${categoryOptions}</select>
          ${mayWritePath('/shopping') ? html`<button type="button" class="btn btn--secondary btn--sm pantry-form__new" id="pantry-new-category">
            <i data-lucide="plus" class="icon-sm" aria-hidden="true"></i>${t('pantry.newCategory')}
          </button>` : nothing}
        </div>
      </div>
      <div class="form-group">
        <label class="form-label" for="pantry-expires">${t('pantry.expiresLabel')}</label>
        <yuvomi-datepicker id="pantry-expires" type="date"
                           value="${isEdit && item!.expires_on ? item!.expires_on : ''}"></yuvomi-datepicker>
        <p class="form-hint">${t('pantry.expiresHint')}</p>
      </div>
      <div class="form-group">
        <label class="form-label" for="pantry-purchased">${t('pantry.purchasedLabel')}</label>
        <yuvomi-datepicker id="pantry-purchased" type="date" max="${todayKey()}"
                           value="${isEdit && item!.purchased_on ? item!.purchased_on : ''}"></yuvomi-datepicker>
      </div>
      ${advancedSectionMarkup(html`
        <div class="form-group">
          <label class="form-label" for="pantry-min">${t('pantry.minQuantityLabel')}</label>
          <input id="pantry-min" class="form-input" type="number" min="0" step="any" inputmode="decimal"
                 aria-describedby="pantry-min-hint">
          <p class="form-hint" id="pantry-min-hint">${t('pantry.minQuantityHint')}</p>
        </div>
        <div class="form-group">
          <label class="form-label" for="pantry-notes">${t('pantry.notesLabel')}</label>
          <textarea id="pantry-notes" class="form-input" rows="3"
                    placeholder="${t('pantry.notesPlaceholder')}"></textarea>
        </div>`,
      { open: isEdit && (item!.min_quantity != null || !!item!.notes), hint: t('pantry.moreDetailsHint') })}
      <div class="modal-panel__footer modal-panel__footer--plain">
        ${isEdit ? html`<button type="button" class="btn btn--danger-outline pantry-form__delete" id="pantry-delete"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}</button>` : nothing}
        <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
        <button type="button" class="btn btn--primary" id="pantry-save">${isEdit ? t('common.save') : t('common.add')}</button>
      </div>`),
    onSave(panel: HTMLElement) {
      panel.querySelector<HTMLInputElement>('#pantry-name')!.value = isEdit ? item!.name : '';
      panel.querySelector<HTMLInputElement>('#pantry-quantity')!.value = isEdit ? String(item!.quantity) : '1';
      panel.querySelector<HTMLSelectElement>('#pantry-unit')!.value = isEdit ? item!.unit : 'pcs';
      panel.querySelector<HTMLSelectElement>('#pantry-location')!.value = isEdit && item!.location_id ? String(item!.location_id) : '';
      panel.querySelector<HTMLSelectElement>('#pantry-category')!.value = isEdit
        ? item!.category
        : (categories.find((c) => c.name === DEFAULT_CATEGORY_NAME)?.name ?? categories[0]?.name ?? DEFAULT_CATEGORY_NAME);
      // The product's minimum (the API returns it on the batch). Remembered as
      // shown, so a save sends it only when it was changed (saveItem).
      const minInput = panel.querySelector<HTMLInputElement>('#pantry-min')!;
      minInput.value = isEdit && item!.min_quantity != null ? String(item!.min_quantity) : '';
      minInput.dataset.initial = minInput.value;
      panel.querySelector<HTMLTextAreaElement>('#pantry-notes')!.value = isEdit && item!.notes ? item!.notes : '';

      panel.querySelector('#pantry-save')!.addEventListener('click', () => saveItem(panel, mode, item));
      panel.querySelector('#pantry-delete')?.addEventListener('click', async () => {
        closeSharedModal({ force: true });
        await removeItem(item!);
        refocusAfterRender();
      });
      panel.querySelector('#pantry-new-location')!.addEventListener('click', () => createChoice(panel, 'location'));
      panel.querySelector('#pantry-new-category')?.addEventListener('click', () => createChoice(panel, 'category'));
      panel.querySelector('#pantry-take')?.addEventListener('click', () => switchToTake(item!));

      wireBlurValidation(panel);
    },
  });
}

export async function saveItem(panel: HTMLElement, mode: 'create' | 'edit', item: PantryItem | null) {
  // Ein Dialog, den ein Rechtewechsel ueberholt hat: POST und PUT endeten im 403.
  if (readOnly()) return;
  const saveBtn = panel.querySelector<HTMLButtonElement>('#pantry-save')!;
  const nameInput = panel.querySelector<HTMLInputElement>('#pantry-name')!;
  const name = nameInput.value.trim();

  if (!name) {
    reportFieldError(nameInput, t('common.nameRequired'));
    return;
  }

  const minInput = panel.querySelector<HTMLInputElement>('#pantry-min')!;
  const minRaw = minInput.value.trim();
  // The picker holds no value for typed text it refuses (unreadable, or past
  // `max`); read as empty it would clear the stored date. The server refuses a
  // day after the household's today; a stored one may stay.
  const boughtInput = panel.querySelector<HTMLElement & { value: string }>('#pantry-purchased')!;
  const boughtRaw = panel.querySelector<HTMLInputElement>('#pantry-purchased .ydp__input')?.value.trim() || boughtInput.value;
  const purchasedOn = boughtRaw ? parseDateInput(boughtRaw) || null : null;
  if (boughtRaw && !purchasedOn) {
    reportFieldError(boughtInput, t('calendar.invalidDate'));
    return;
  }
  if (purchasedOn && purchasedOn > todayKey() && purchasedOn !== item?.purchased_on) {
    reportFieldError(boughtInput, t('pantry.purchasedFuture'));
    return;
  }

  const payload: PantryItemPayload = {
    name,
    quantity: normalizePantryQuantity(panel.querySelector<HTMLInputElement>('#pantry-quantity')!.value, { fallback: 1 }),
    unit: panel.querySelector<HTMLSelectElement>('#pantry-unit')!.value,
    // A number, not the option's digit text: the API takes digit text only as a legacy form (#2810).
    location_id: Number(panel.querySelector<HTMLSelectElement>('#pantry-location')!.value) || null,
    category: panel.querySelector<HTMLSelectElement>('#pantry-category')!.value,
    expires_on: panel.querySelector<HTMLElement & { value: string }>('#pantry-expires')!.value || null,
    notes: panel.querySelector<HTMLTextAreaElement>('#pantry-notes')!.value.trim() || null,
  };
  // THE MINIMUM IS THE PRODUCT'S (#1448, step 3): sent only when the field was
  // changed. A new batch of a product, or an edit that moves a batch to
  // another product by its name, must not overwrite that product's minimum
  // with what the field happened to show.
  if (minRaw !== (minInput.dataset.initial ?? '').trim()) {
    payload.min_quantity = minRaw === '' ? null : normalizePantryQuantity(minRaw, { fallback: 0 });
  }

  // An edit sends the date only when it was changed (#2883), so a dialog
  // opened before a take-over from shopping does not write the old day back.
  if (mode === 'create' || purchasedOn !== item!.purchased_on) payload.purchased_on = purchasedOn;

  saveBtn.disabled = true;
  try {
    // Nur diesen Dialog schliessen, nicht einen, der waehrend der Anfrage
    // aufgegangen ist (#1997).
    const dialog = captureModalContext();
    if (mode === 'create') {
      const res = await api.post('/pantry', payload);
      state.items.push(res.data);
    } else {
      const res = await api.put(`/pantry/${item!.id}`, payload);
      const idx = state.items.findIndex((i) => i.id === item!.id);
      if (idx >= 0) state.items[idx] = res.data;
    }
    // location_name/location_icon kommen aus dem JOIN der Liste, nicht aus der
    // Einzel-Antwort - deshalb nach dem Speichern einmal frisch laden, damit
    // Gruppierung und Meta-Zeile stimmen.
    await reloadAfterSave(() => loadPantry());
    closeSharedModal({ force: true, context: dialog });
    renderFilters();
    pantryHooks.renderList!({ motion: true });
    showToast(mode === 'create' ? t('pantry.created') : t('pantry.updated'), 'success');
  } catch (err) {
    saveBtn.disabled = false;
    showToast(errorSentence(err), 'danger');
  }
}
