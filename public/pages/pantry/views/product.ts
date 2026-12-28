/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { draw, elementsOf, foreign, type Markup } from '/utils/lit-draw.ts';
import { mayTransferPantryToShopping } from '/utils/kitchen-transfer.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { toggleRegion } from '/utils/collapse.ts';
import { hasPantryMinimum } from '/utils/pantry-status.ts';
import { pantryMod, state, expandedProducts } from '../state.ts';
import { quantityText } from '../format.ts';
import { matchesPlace, productStock, productKeyOf, batchesByProduct, productTotal, productTotalText, productWhereText, productBadges, mergeTargets } from '../products.ts';
import { readOnly, announce } from '../common.ts';
import { shortfallText } from '../to-shopping.ts';
import { whereMarkup, badgesMarkup, deleteReveal, acknowledgeQuantity, rowEl, rowMarkup, cartMarkup, restockMarkup } from './row.ts';
import type { PantryItem, PantryProductEntry, PantryProductItem, PantryStock, PantryTransferEntry } from '../types.ts';

/**
 * A product of the stock list (#1448, step 2), in one of three shapes:
 *
 * - ONE BATCH: exactly today's row, with its place in the meta line. Grouping
 *   must not cost the common case anything.
 * - SEVERAL BATCHES: a product row with the total ("4 l in all") and where it
 *   is ("2 places", or "2 batches" in one place), and the batches underneath,
 *   each one today's row named by its place, or by its best-before date when
 *   all of them share one place (the product row names it once). The product
 *   row only opens and closes, the dashboard's overdue group is the pattern (a
 *   button with
 *   `aria-expanded`/`aria-controls`, the region switched in place by
 *   `toggleRegion`, the open state kept for the visit). Its badges are the
 *   most urgent expiry of its batches, so a collapsed product still says that
 *   a batch has expired, and the product's "Running low" or "Out of stock",
 *   read over its total against its minimum (step 3), with the cart that puts
 *   the shortfall on the shopping list. No stepper and no swipe: a step on a
 *   total has no batch to book. Its batches carry their expiry but no
 *   "Running low" of their own: low is a fact of the product.
 * - NO BATCH: the product outlived its last batch. With a minimum it reads as
 *   out of stock, with its minimum and the cart that hands it to Shopping;
 *   without one it is listed plainly (emptyProductMarkup).
 */
export function productMarkup(product: PantryProductEntry): Markup {
  if (!product.batches.length) return emptyProductMarkup(product);
  if (product.batches.length === 1) {
    return rowMarkup(product.batches[0], { batch: false, total: null, stock: product.stock });
  }

  const open = expandedProducts.has(product.key) || product.openForSearch;
  const regionId = `pantry-batches-${product.key}`;
  const total = productTotal(product.batches);
  const visibleBatches = product.batches.filter(matchesPlace);
  const places = new Set(visibleBatches.map((b) => b.location_id ?? 'none')).size;

  // THE STATUS FOLLOWS THE TOTAL in the meta line, like a batch row's status
  // after its quantity (R24): collapsed, the product row is the only place that
  // can say a batch has expired.
  //
  // The places are the second half of the meta line, like a batch row's
  // best-before and place: with two statuses and the cart (step 3) a narrow
  // row moves them to a line of their own instead of cutting off "Running
  // low" (pantry.css).
  const where = whereMarkup([(sep) => html`<span class="pantry-product__where">${sep}${productWhereText(visibleBatches)}</span>`]);
  const text = html`<span class="pantry-product__text"><span class="pantry-row__headline"><span class="list-row__name">${product.name}</span></span><span class="list-row__meta pantry-row__meta"><span class="pantry-product__total">${productTotalText(total, product.unit)}</span><span class="pantry-row__badges pantry-product__badges">${badgesMarkup(productBadges(visibleBatches, product.stock))}</span>${where}</span></span>`;

  // The cart of the product, beside the toggle and not in it: a button inside
  // a button is no button. The slot is there when the shopping list may be
  // written, so the row keeps its width when the cart comes and goes.
  // Beside it, for a product that may be written, the more button with its
  // edit, merge and delete (#1448, step 5).
  const actions = productCartActions(product, { cart: mayTransferPantryToShopping() });

  return html`<li class="pantry-product" data-product-key="${product.key}"><div class="list-row pantry-product__row"><button type="button" class="list-row__main list-row__main--interactive pantry-product__toggle" data-action="toggle-product" aria-expanded="${open ? 'true' : 'false'}" aria-controls="${regionId}">${text}<i data-lucide="chevron-down" class="icon-sm list-group__chevron${open ? '' : ' list-group__chevron--collapsed'}" aria-hidden="true"></i></button>${actions}</div><ul class="pantry-batches" id="${regionId}" ?hidden=${!open}>${visibleBatches.map((batch) => rowMarkup(batch, { batch: true, byDate: places === 1, total }))}</ul></li>`;
}

/**
 * A product without batches: 0 in its unit and, when it has one, its minimum
 * ("0 pcs · min. 3 pcs"): the minimum that says "you have 0" is seen here.
 * It is out of stock, with the badge and the cart that hands it to Shopping
 * with the shortfall, only when it has a minimum (#2118, point 3): without
 * one it tells nobody that something is missing, so it is listed plainly.
 * Nothing to step; its more button edits, merges or deletes it (productMenu).
 *
 * It can be deleted (brought forward from step 5): the same swipe to the row
 * end as a batch on touch, and "Delete" in the row's more button. Both with
 * the undo toast of a batch (removeProduct).
 */
export function emptyProductMarkup(product: PantryProductEntry): Markup {
  const deletable = !readOnly() && product.id != null;
  const stage = deletable
    ? 'swipe-row pantry-swipe pantry-product pantry-product--empty'
    : 'pantry-product pantry-product--empty';
  // Its own key space: a batch's swipe id is its id, and the ids may meet.
  const swipeId = deletable ? `product-${product.id}` : nothing;

  // Out only with a minimum (pantryProductStock): the badge and the tint follow.
  const out = Boolean(product.stock?.out);
  const rowClass = out ? 'list-row pantry-row pantry-row--out' : 'list-row pantry-row';
  const badge = out ? badgesMarkup([{ tone: 'danger', text: t('pantry.badgeOut') }]) : nothing;
  // The minimum is the second half of the meta line, like a batch row's
  // best-before and place (whereMarkup): "0 pcs · Out of stock · min. 3 pcs",
  // and on a narrow row with the badge it moves to a line of its own.
  const minimum = hasPantryMinimum(product.minQuantity)
    ? whereMarkup([(sep) => html`<span class="pantry-product__min">${sep}${t('pantry.minimumShort', { quantity: quantityText({ quantity: product.minQuantity, unit: product.unit }) })}</span>`])
    : nothing;
  const main = html`<div class="list-row__main pantry-row__main"><span class="pantry-row__headline"><span class="list-row__name">${product.name}</span></span><span class="list-row__meta pantry-row__meta"><span class="pantry-row__quantity">${quantityText({ quantity: 0, unit: product.unit })}</span><span class="pantry-row__badges">${badge}</span>${minimum}</span></div>`;

  // Der Warenkorb schreibt in den EINKAUF: gefragt wird dessen Recht (#1265).
  const cartAllowed = product.id != null && mayTransferPantryToShopping();
  const actions = productCartActions(product, { cart: cartAllowed });

  return html`<li class="${stage}" data-product-key="${product.key}" data-swipe-id=${swipeId}>${deletable ? deleteReveal() : nothing}<div class="${rowClass}">${main}${actions}</div></li>`;
}

/**
 * The more button of a product row (#1448, step 5): edit the product, merge
 * it into another one in the same unit (only when there is one), delete it.
 * Destructive actions sit behind the more button (component canon), and a
 * product row has no dialog whose footer would be their fixed place. None
 * without the right to write the pantry, and none for a batch without a
 * product (an older version wrote it; the next start adopts it).
 */
function productMenu(product: PantryProductItem): unknown {
  if (readOnly() || product.id == null) return nothing;
  const known = state.products.find((p) => p.id === product.id);
  const merge = known != null && mergeTargets(known).length > 0;
  return foreign(rowMenuHtml({
    id: `pantry-product-menu-${product.id}`,
    label: t('common.moreActionsNamed', { name: product.name }),
    items: [
      { action: 'edit-product', id: product.id, icon: 'pencil', label: t('pantry.editProduct') },
      merge && { action: 'merge-product', id: product.id, icon: 'merge', label: t('pantry.mergeProduct') },
      { action: 'delete-product', id: product.id, icon: 'trash-2', label: t('common.delete'), danger: true },
    ],
  }));
}

/**
 * The actions zone of a product row: the cart slot, with the cart when the
 * product is low or out, and the more button (productMenu). The cart hands
 * the PRODUCT over (`pantry_product_id`) with its shortfall over all batches.
 * `cart: false` keeps the slot empty (no right to write Shopping), so the row
 * keeps its width when the cart comes and goes. Nothing at all when neither
 * may be there.
 */
function productCartActions(product: PantryProductItem, { cart: withCart = true }: { cart?: boolean } = {}): Markup | typeof nothing {
  const menu = productMenu(product);
  const cart = withCart && product.id != null && (product.stock.out || product.stock.low)
    ? cartMarkup(product, product.name, product.id) : nothing;
  const restock = !readOnly() && (!product.batches.length || product.stock.out)
    ? restockMarkup(product.name, product.id, product.batches[0]?.id) : nothing;
  if (!withCart && menu === nothing && restock === nothing) return nothing;
  return html`<div class="list-row__actions pantry-product__actions"><div class="pantry-row__cart-slot">${cart}${restock}</div>${menu}</div>`;
}

/**
 * What goes to Shopping for a product: the batch for a product with one (the
 * row's own cart does the same), the product otherwise, each with the
 * shortfall of the product's total to its minimum.
 */
export function shoppingEntry(product: PantryProductItem): PantryTransferEntry {
  const quantity = shortfallText({ quantity: product.stock.total, min_quantity: product.minQuantity, unit: product.unit });
  if (product.batches.length === 1 || product.id == null) {
    return { pantry_item_id: product.batches[0].id, quantity };
  }
  return { pantry_product_id: product.id, quantity };
}

/** Opens or closes a product's batches in place; the button keeps the focus. */
export function toggleProduct(btn: HTMLElement) {
  const li = btn.closest<HTMLElement>('.pantry-product');
  const region = li?.querySelector<HTMLElement>(':scope > .pantry-batches');
  if (!li || !region) return;
  const open = btn.getAttribute('aria-expanded') !== 'true';
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  btn.querySelector('.list-group__chevron')?.classList.toggle('list-group__chevron--collapsed', !open);
  if (open) expandedProducts.add(li.dataset.productKey!);
  else expandedProducts.delete(li.dataset.productKey!);
  toggleRegion(region, open);
}

/** A product as productMarkup draws it, found by its key (after a step). */
export function productEntryOf(key: string): PantryProductItem | null {
  const byProduct = batchesByProduct();
  const batches: PantryItem[] = byProduct.get(key) ?? [];
  const product = state.products.find((p) => `p${p.id}` === key);
  const stock = productStock().get(key) as PantryStock | undefined;
  if (!stock) return null;
  return {
    key,
    id: product?.id ?? null,
    name: product?.name ?? batches[0]?.name ?? '',
    unit: product?.unit ?? batches[0]?.unit,
    minQuantity: stock.min,
    batches,
    stock,
  };
}

/**
 * After a step the product's total follows: on the product row (with its
 * "Running low" and cart) and, in the flat filter list, on every batch row of
 * that product that names it.
 */
export function refreshProductTotals(item: PantryItem, { speak = true }: { speak?: boolean } = {}) {
  const key = productKeyOf(item);
  // What the user sees: a batch in its undo window is gone from the list.
  const batches: PantryItem[] = batchesByProduct().get(key) ?? [];
  if (!batches.length || !pantryMod._container) return;
  const visibleBatches = batches.filter(matchesPlace);
  const text = productTotalText(productTotal(batches), item.unit);
  const head = `.pantry-product[data-product-key="${key}"] > .pantry-product__row`;
  for (const el of pantryMod._container.querySelectorAll(`${head} .pantry-product__total`)) el.textContent = text;
  for (const el of pantryMod._container.querySelectorAll(`${head} .pantry-product__where`)) el.textContent = visibleBatches.length ? productWhereText(visibleBatches) : '';
  const entry = productEntryOf(key);
  for (const el of pantryMod._container.querySelectorAll(`${head} .pantry-product__badges`)) draw(el, html`${badgesMarkup(productBadges(visibleBatches, entry?.stock))}`);
  if (entry) {
    for (const el of pantryMod._container.querySelectorAll(`${head} .pantry-product__actions`)) {
      el.replaceWith(...elementsOf(productCartActions(entry, { cart: mayTransferPantryToShopping() })));
    }
  }
  for (const el of pantryMod._container.querySelectorAll(`.pantry-row[data-product-key="${key}"] .pantry-row__total`)) {
    // Its separator only where a part stands before it: as the first part the
    // line's own one (`.pantry-row__lead-sep`, whereMarkup) is there already.
    el.textContent = el.previousElementSibling?.classList.contains('pantry-row__lead-sep') ? text : ` · ${text}`;
  }
  // The one live region says the new total with the batch's quantity.
  if (speak && batches.length > 1) announce(`${item.name}: ${quantityText(item)}, ${text}`);
}

export function refreshRowQuantity(row: HTMLElement, item: PantryItem, { stepped = false }: { stepped?: boolean } = {}) {
  const value = row.querySelector('.pantry-row__quantity');
  if (value) value.textContent = quantityText(item);
  announce(`${item.name}: ${quantityText(item)}`);

  const minus = row.querySelector<HTMLButtonElement>('[data-action="decrease"]');
  if (minus) {
    const willDisable = Number(item.quantity) <= 0;
    // Einen fokussierten Button zu deaktivieren wirft den Fokus auf <body>.
    // Vorher auf „+" ausweichen - das ist ohnehin die einzige Aktion, die auf
    // einem leeren Artikel noch sinnvoll ist.
    if (willDisable && !minus.disabled && document.activeElement === minus) {
      row.querySelector<HTMLButtonElement>('[data-action="increase"]')?.focus();
    }
    minus.disabled = willDisable;
  }

  row.classList.toggle('pantry-row--out', Number(item.quantity) <= 0);

  // Bestands-Badge und Einkaufs-Aktion hängen an der Menge und müssen mitgehen.
  // Der Warenkorb-Slot wird als GANZES getauscht, nicht der Knopf darin: der Slot
  // hält die Breite der Bedienzone konstant, auch wenn er leer ist.
  const fresh = rowEl(item);
  row.querySelector('.pantry-row__main')?.replaceWith(fresh.querySelector<HTMLElement>('.pantry-row__main')!);
  row.querySelector('.pantry-row__cart-slot')?.replaceWith(fresh.querySelector<HTMLElement>('.pantry-row__cart-slot')!);
  refreshProductTotals(item);
  // DER SCHRITT QUITTIERT SICH AN DER MENGE (R24, G3-Vorrat-P3-1). Der Wert
  // steht seit 2026-08-12 bewusst in der Metazeile statt zwischen den Knoepfen
  // (eine Zeile weniger je Artikel); damit man nach „+" nicht sucht, WO sich
  // etwas geaendert hat, leuchtet die Menge kurz im Modulton auf.
  if (stepped) acknowledgeQuantity(row.querySelector('.pantry-row__quantity'));
}
