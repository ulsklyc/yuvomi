/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { html } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { draw, foreign } from '/utils/lit-draw.ts';
import { openModal as openSharedModal, closeModal as closeSharedModal, confirmOverModal, type DialogHandle } from '/components/modal/index.ts';
import { reportFieldError, reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { parseAmountInput, toStoredNumber } from '/utils/money.ts';
import { categoryLabel } from '/utils/shopping-categories.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { PANTRY_UNITS, MAX_PANTRY_QUANTITY, normalizePantryQuantity } from '/shared/pantry-units.ts';
import { pantryHooks, state, pendingProductDeletes } from '../state.ts';
import { mergeTargets } from '../products.ts';
import { formatQuantity, unitLabel } from '../format.ts';
import { readOnly } from '../common.ts';
import { loadPantry } from '../data.ts';
import { renderFilters } from '../views/filters.ts';
import type { PantryProduct } from '../types.ts';

// --------------------------------------------------------
// Edit, merge (#1448, step 5)
// --------------------------------------------------------

/*
 * A PRODUCT IS EDITED AS A WHOLE from the more button of its row (a product
 * with several batches, or none): name, unit, category and minimum, written
 * to every batch by the server (PATCH /pantry/products/:id). A product with
 * one batch has no row of its own: the batch dialog is its editor, and a
 * rename there moves the batch with its minimum and recipe links (step 3).
 *
 * A NAME AND UNIT THAT ANOTHER PRODUCT HAS is a merge, and a merge is asked
 * for, never done in passing: the server refuses the save (409
 * `pantry_product_exists`), and the dialog asks over itself whether to merge
 * into that product. "Merge" in the menu does the same with a product chosen
 * from the list: only products in the same unit are offered, since the server
 * does not add up 500 g and 2 pcs.
 */

/** Closes this dialog and no other (#3059: the handle closes its own dialog). */
function closeOwn(dialog: DialogHandle | null) {
  if (dialog) dialog.close({ force: true });
  else closeSharedModal({ force: true });
}

/** After a product write: the page as the server has it now, drawn anew. */
async function redrawAfterProductWrite() {
  await reloadAfterSave(() => loadPantry());
  renderFilters();
  pantryHooks.renderList!({ motion: true });
}

/**
 * The product dialog: name, unit, category and minimum, for all its batches.
 */
export function openProductModal(product: PantryProduct) {
  if (readOnly()) return;
  let handle: DialogHandle | null = null;
  const unitOptions = PANTRY_UNITS.map((unit: string) => html`<option value="${unit}">${unitLabel(unit)}</option>`);
  const categoryOptions = state.categories.map((cat) => html`<option value="${cat.name}">${categoryLabel(cat.name)}</option>`);
  handle = openSharedModal({
    title: t('pantry.editProduct'),
    size: 'md',
    initialFocus: 'edit',
    mount: (body: HTMLElement) => draw(body, html`
      <form id="pantry-product-form" novalidate>
        <p class="form-hint" id="pantry-product-hint">${t('pantry.productEditHint')}</p>
        <div class="form-group">
          <label class="form-label" for="pantry-product-name">${t('common.nameLabel')}${foreign(REQUIRED_MARK)}</label>
          <input id="pantry-product-name" class="form-input" type="text" required aria-describedby="pantry-product-hint">
        </div>
        <div class="form-pair">
          <div class="form-group">
            <label class="form-label" for="pantry-product-unit">${t('pantry.unitLabel')}</label>
            <select id="pantry-product-unit" class="form-input">${unitOptions}</select>
          </div>
          <div class="form-group">
            <label class="form-label" for="pantry-product-category">${t('pantry.categoryLabel')}</label>
            <select id="pantry-product-category" class="form-input">${categoryOptions}</select>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label" for="pantry-product-min">${t('pantry.minQuantityLabel')}</label>
          <input id="pantry-product-min" class="form-input" type="text" inputmode="decimal" autocomplete="off" spellcheck="false"
                 aria-describedby="pantry-product-min-hint">
          <p class="form-hint" id="pantry-product-min-hint">${t('pantry.minQuantityHint')}</p>
        </div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary" id="pantry-product-save">${t('common.save')}</button>
        </div>
      </form>`),
    onSave(panel: HTMLElement) {
      panel.querySelector<HTMLInputElement>('#pantry-product-name')!.value = product.name;
      panel.querySelector<HTMLSelectElement>('#pantry-product-unit')!.value = product.unit;
      panel.querySelector<HTMLSelectElement>('#pantry-product-category')!.value = product.category;
      // Without grouping: the field is read back with parseAmountInput(), which takes "1.500" for no number.
      panel.querySelector<HTMLInputElement>('#pantry-product-min')!.value = product.min_quantity != null ? toStoredNumber(product.min_quantity) : '';
      panel.querySelector('#pantry-product-form')!.addEventListener('submit', (e: Event) => {
        e.preventDefault();
        saveProduct(panel, product, handle);
      });
    },
  });
}

/**
 * What the dialog changes, field by field: only a changed field is sent, so a
 * save that changes the category does not write the name to every batch.
 * Null when a field is wrong (said at the field).
 */
function productChanges(panel: HTMLElement, product: PantryProduct): Record<string, unknown> | null {
  const form = panel.querySelector<HTMLFormElement>('#pantry-product-form');
  if (reportFieldErrors(constraintErrors(form))) return null;
  const nameInput = panel.querySelector<HTMLInputElement>('#pantry-product-name')!;
  const name = nameInput.value.trim();
  if (!name) {
    reportFieldError(nameInput, t('common.nameRequired'));
    return null;
  }
  const minInput = panel.querySelector<HTMLInputElement>('#pantry-product-min')!;
  const min = parseAmountInput(minInput.value);
  const minProblem = min === null ? null
    : Number.isNaN(min) ? t('common.fieldNumber')
      : min < 0 ? t('common.fieldMin', { min: formatQuantity(0) })
        : min > MAX_PANTRY_QUANTITY ? t('common.fieldMax', { max: formatQuantity(MAX_PANTRY_QUANTITY) })
          : null;
  if (minProblem) {
    reportFieldError(minInput, minProblem);
    return null;
  }

  const changes: Record<string, unknown> = {};
  if (name !== product.name) changes.name = name;
  const unit = panel.querySelector<HTMLSelectElement>('#pantry-product-unit')!.value;
  if (unit !== product.unit) changes.unit = unit;
  const category = panel.querySelector<HTMLSelectElement>('#pantry-product-category')!.value;
  if (category !== product.category) changes.category = category;
  const minimum = min === null ? null : normalizePantryQuantity(min, { fallback: 0 });
  if (minimum !== (product.min_quantity ?? null)) changes.min_quantity = minimum;
  return changes;
}

export async function saveProduct(panel: HTMLElement, product: PantryProduct, dialog: DialogHandle | null = null) {
  // A dialog overtaken by a change of rights: the PATCH would end in a 403.
  if (readOnly()) return;
  const changes = productChanges(panel, product);
  if (!changes) return;
  const saveBtn = panel.querySelector<HTMLButtonElement>('#pantry-product-save');
  if (!Object.keys(changes).length) {
    closeOwn(dialog);
    return;
  }
  if (saveBtn) saveBtn.disabled = true;
  try {
    await api.patch(`/pantry/products/${product.id}`, changes);
    await redrawAfterProductWrite();
    closeOwn(dialog);
    showToast(t('pantry.productUpdated'), 'success');
  } catch (err) {
    if (saveBtn) saveBtn.disabled = false;
    const e = err as Error & { status?: number; data?: { reason?: string; data?: PantryProduct } };
    const other = e.data?.reason === 'pantry_product_exists' ? e.data.data : null;
    if (other) {
      // The merge the server would take: into a product in the unit this one
      // has (a merge keeps the units, a changed unit is not part of it), and
      // not into one that is in its own undo window. Otherwise the clash is
      // said at the name field.
      if (other.unit !== product.unit || pendingProductDeletes.has(other.id)) {
        reportFieldError(panel.querySelector<HTMLInputElement>('#pantry-product-name')!, t('pantry.errorProductExists'));
        return;
      }
      // Over the dialog: "Cancel" gives it back with what was typed.
      const merge = await confirmOverModal(t('pantry.productExistsMerge', { name: product.name, target: other.name }), {
        confirmLabel: t('pantry.mergeAction'),
        detail: t('pantry.mergeHint', { name: product.name }),
      });
      // Merged, the product this dialog edits is gone: the dialog goes with it.
      if (merge && await mergeProducts(product, other)) {
        closeOwn(dialog);
        refocusAfterRender();
      }
      return;
    }
    showToast(errorSentence(err), 'danger');
  }
}

/**
 * Merges `product` into `target` on the server and redraws. The toast names
 * both. A refusal (another unit meanwhile, a product gone) says why and
 * reloads, so the list shows what is there.
 */
export async function mergeProducts(product: PantryProduct, target: PantryProduct): Promise<boolean> {
  if (readOnly()) return false;
  try {
    await api.post(`/pantry/products/${product.id}/merge`, { into: target.id });
    await redrawAfterProductWrite();
    showToast(t('pantry.merged', { name: product.name, target: target.name }), 'success');
    return true;
  } catch (err) {
    showToast(errorSentence(err), 'danger');
    loadPantry().then(() => { renderFilters(); pantryHooks.renderList!(); }).catch(() => {});
    return false;
  }
}

/**
 * The merge dialog: which product this one goes into. Only products in the
 * same unit are offered (mergeTargets); the menu offers "Merge" only when
 * there is one.
 */
export function openMergeModal(product: PantryProduct) {
  if (readOnly()) return;
  const targets = mergeTargets(product);
  if (!targets.length) return;
  let handle: DialogHandle | null = null;
  handle = openSharedModal({
    title: t('pantry.mergeTitle', { name: product.name }),
    size: 'sm',
    mount: (body: HTMLElement) => draw(body, html`
      <form id="pantry-merge-form" novalidate>
        <div class="form-group">
          <label class="form-label" for="pantry-merge-target">${t('pantry.mergeTargetLabel')}</label>
          <select id="pantry-merge-target" class="form-input" aria-describedby="pantry-merge-hint">
            ${targets.map((p) => html`<option value="${p.id}">${p.name}</option>`)}
          </select>
          <p class="form-hint" id="pantry-merge-hint">${t('pantry.mergeHint', { name: product.name })}</p>
        </div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary" id="pantry-merge-submit">${t('pantry.mergeAction')}</button>
        </div>
      </form>`),
    onSave(panel: HTMLElement) {
      panel.querySelector('#pantry-merge-form')!.addEventListener('submit', async (e: Event) => {
        e.preventDefault();
        const id = Number(panel.querySelector<HTMLSelectElement>('#pantry-merge-target')!.value);
        const target = targets.find((p) => p.id === id);
        if (!target) return;
        const submit = panel.querySelector<HTMLButtonElement>('#pantry-merge-submit');
        if (submit) submit.disabled = true;
        closeOwn(handle);
        await mergeProducts(product, target);
        refocusAfterRender();
      });
    },
  });
}
