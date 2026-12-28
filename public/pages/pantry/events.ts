/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { wireSwipeRows, maybeShowSwipeHint } from '/utils/swipe-row.ts';
import { state } from './state.ts';
import { readOnly, READ_SAFE_ACTIONS } from './common.ts';
import { sendToShopping } from './to-shopping.ts';
import { shoppingEntry, toggleProduct, productEntryOf } from './views/product.ts';
import { adjustQuantity } from './quantity.ts';
import { removeItem, removeProduct, deleteProduct } from './delete.ts';
import { openItemReadModal, openItemModal } from './dialogs/item.ts';
import { openProductModal, openMergeModal } from './dialogs/product.ts';

/**
 * Wisch zum Zeilenende loescht - mit dem Rueckweg, den removeItem() schon hat
 * (Undo-Toast). Die Zeile verlaesst die Liste, also laeuft die Flaeche zur
 * vollen Breite (#1804); "Rueckgaengig" holt die Zeile wieder.
 */
export function wirePantrySwipe(list: HTMLElement) {
  // Regel 3 in utils/module-access.ts: bei Nur-lesen bleibt die VERDRAHTUNG
  // aus, samt Wisch-Hinweis. Ein Riegel in `run` kaeme zu spaet - die Zeile
  // waere schon weggewischt, bevor jemand fragt.
  if (readOnly()) return null;
  const optionen = {
    card: '.pantry-row',
    ignore: '.pantry-stepper, .pantry-row__cart, .pantry-restock, .popover-menu__trigger',
    trailing: {
      reveal: '.swipe-reveal--delete',
      flyOut: true,
      run: (row: HTMLElement) => {
        // A product without batches carries `product-<id>` (emptyProductMarkup).
        const product = state.products.find((p) => `product-${p.id}` === row.dataset.swipeId);
        if (product) { removeProduct(product); return; }
        const item = state.items.find((i) => String(i.id) === row.dataset.swipeId);
        if (item) removeItem(item);
      },
    },
  };
  wireSwipeRows(list, optionen);
  maybeShowSwipeHint(list);
  return optionen;
}

// --------------------------------------------------------
// Interaktion
// --------------------------------------------------------
export function onListClick(e: MouseEvent) {
  const btn = (e.target as Element).closest<HTMLButtonElement>('[data-action]');
  if (!btn) return;

  // Der eine Riegel fuer alle Aktionen darunter (siehe READ_SAFE_ACTIONS): das
  // Markup nimmt die Affordanz, diese Zeile den Effekt eines Knotens, den ein
  // Rechtewechsel ueberholt hat.
  if (readOnly() && !READ_SAFE_ACTIONS.has(btn.dataset.action!)) return;

  // The product row and the cart of a product without batches carry no batch.
  if (btn.dataset.action === 'toggle-product') { toggleProduct(btn); return; }
  if (btn.dataset.action === 'to-shopping-product') {
    const product = productEntryOf(`p${Number(btn.dataset.productId)}`);
    if (product) sendToShopping([product], btn, [shoppingEntry(product)]);
    return;
  }
  if (btn.dataset.action === 'restock') {
    const batch = state.items.find((item) => item.id === Number(btn.dataset.batchId));
    const product = state.products.find((item) => item.id === Number(btn.dataset.productId));
    if (product ?? batch) openItemModal('create', null, product ?? batch);
    return;
  }
  // The more button of a product row (#1448, step 5).
  if (btn.dataset.action === 'delete-product' || btn.dataset.action === 'edit-product' || btn.dataset.action === 'merge-product') {
    const product = state.products.find((p) => p.id === Number(btn.dataset.id));
    if (!product) return;
    if (btn.dataset.action === 'edit-product') openProductModal(product);
    else if (btn.dataset.action === 'merge-product') openMergeModal(product);
    else deleteProduct(product);
    return;
  }

  const row = btn.closest<HTMLElement>('.pantry-row[data-id]');
  if (!row) return;
  const item = state.items.find((i) => i.id === Number(row.dataset.id));
  if (!item) return;

  if (btn.dataset.action === 'details') { openItemReadModal(item); return; }
  if (btn.dataset.action === 'edit') { openItemModal('edit', item); return; }
  if (btn.dataset.action === 'to-shopping') { sendToShopping([item], btn); return; }
  if (btn.dataset.action === 'increase') { adjustQuantity(item, +1, row); return; }
  if (btn.dataset.action === 'decrease') { adjustQuantity(item, -1, row); }
}
