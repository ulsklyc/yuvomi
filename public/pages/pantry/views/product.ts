/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { mayTransferPantryToShopping } from '/utils/kitchen-transfer.js';
import { rowMenuHtml } from '/utils/row-action.js';
import { toggleRegion } from '/utils/ux.js';
import { hasPantryMinimum } from '/utils/pantry-status.js';
import { pantryMod, state, expandedProducts, pendingDeletes } from '../state.ts';
import { quantityText } from '../format.ts';
import { productStock, productKeyOf, batchesByProduct, productTotal, productTotalText, productWhereText, fillProductBadge } from '../products.ts';
import { readOnly, announce } from '../common.ts';
import { shortfallText } from '../to-shopping.ts';
import { whereEl, acknowledgeQuantity, rowEl, cartEl } from './row.ts';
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
 *   without one it is listed plainly (emptyProductEl).
 */
export function productEl(product: PantryProductEntry): HTMLLIElement {
  if (!product.batches.length) return emptyProductEl(product);
  if (product.batches.length === 1) {
    return rowEl(product.batches[0], { batch: false, total: null, stock: product.stock });
  }

  const open = expandedProducts.has(product.key) || product.openForSearch;
  const regionId = `pantry-batches-${product.key}`;
  const total = productTotal(product.batches);
  const places = new Set(product.batches.map((b) => b.location_id ?? 'none')).size;

  const li = document.createElement('li');
  li.className = 'pantry-product';
  li.dataset.productKey = product.key;

  const row = document.createElement('div');
  row.className = 'list-row pantry-product__row';

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'list-row__main list-row__main--interactive pantry-product__toggle';
  toggle.dataset.action = 'toggle-product';
  toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  toggle.setAttribute('aria-controls', regionId);

  const text = document.createElement('span');
  text.className = 'pantry-product__text';
  // The most urgent expiry stands after the total, like a batch row's status
  // after its quantity: collapsed, the product row is the only place that can
  // say a batch has expired.
  const headline = document.createElement('span');
  headline.className = 'pantry-row__headline';
  const name = document.createElement('span');
  name.className = 'list-row__name';
  name.textContent = product.name;
  const badges = document.createElement('span');
  badges.className = 'pantry-row__badges pantry-product__badges';
  fillProductBadge(badges, product.batches, product.stock);
  headline.append(name);
  // Wie die Charge (R24): der Status folgt der Summe in der Metazeile.
  const meta = document.createElement('span');
  meta.className = 'list-row__meta pantry-row__meta';
  const totalEl = document.createElement('span');
  totalEl.className = 'pantry-product__total';
  totalEl.textContent = productTotalText(total, product.unit);
  const where = document.createElement('span');
  where.className = 'pantry-product__where';
  where.textContent = ` · ${productWhereText(product.batches)}`;
  // The places are the second half of the meta line, like a batch row's
  // best-before and place: with two statuses and the cart (step 3) a narrow
  // row moves them to a line of their own instead of cutting off "Running
  // low" (pantry.css).
  meta.append(totalEl, badges, whereEl([where]));
  text.append(headline, meta);

  toggle.append(text);
  toggle.insertAdjacentHTML('beforeend',
    `<i data-lucide="chevron-down" class="icon-sm list-group__chevron${open ? '' : ' list-group__chevron--collapsed'}" aria-hidden="true"></i>`);
  row.appendChild(toggle);
  // The cart of the product, beside the toggle and not in it: a button inside
  // a button is no button. The slot is there when the shopping list may be
  // written, so the row keeps its width when the cart comes and goes.
  if (mayTransferPantryToShopping()) row.appendChild(productCartActions(product));

  const batches = document.createElement('ul');
  batches.className = 'pantry-batches';
  batches.id = regionId;
  batches.hidden = !open;
  for (const batch of product.batches) batches.appendChild(rowEl(batch, { batch: true, byDate: places === 1, total }));

  li.append(row, batches);
  return li;
}

/**
 * A product without batches: 0 in its unit and, when it has one, its minimum
 * ("0 pcs · min. 3 pcs"): the minimum that says "you have 0" is seen here.
 * It is out of stock, with the badge and the cart that hands it to Shopping
 * with the shortfall, only when it has a minimum (#2118, point 3): without
 * one it tells nobody that something is missing, so it is listed plainly.
 * Nothing to step and nothing to edit yet (editing a product is step 5).
 *
 * It can be deleted (brought forward from step 5, only while it has no batch):
 * the same swipe to the row end as a batch on touch, and, since it has no
 * dialog whose footer would be the fixed place, the row's more button with
 * "Delete" (component canon: destructive actions sit behind it). Both with
 * the undo toast of a batch (removeProduct).
 */
export function emptyProductEl(product: PantryProductEntry): HTMLLIElement {
  const deletable = !readOnly() && product.id != null;
  const li = document.createElement('li');
  li.className = deletable
    ? 'swipe-row pantry-swipe pantry-product pantry-product--empty'
    : 'pantry-product pantry-product--empty';
  li.dataset.productKey = product.key;
  if (deletable) {
    // Its own key space: a batch's swipe id is its id, and the ids may meet.
    li.dataset.swipeId = `product-${product.id}`;
    li.insertAdjacentHTML('beforeend', `
    <div class="swipe-reveal swipe-reveal--delete swipe-reveal--trailing" aria-hidden="true">
      <i data-lucide="trash-2" class="icon-md"></i>
      <span>${esc(t('common.delete'))}</span>
    </div>`);
  }

  // Out only with a minimum (pantryProductStock): the badge and the tint follow.
  const out = Boolean(product.stock?.out);
  const row = document.createElement('div');
  row.className = out ? 'list-row pantry-row pantry-row--out' : 'list-row pantry-row';

  const main = document.createElement('div');
  main.className = 'list-row__main pantry-row__main';
  const headline = document.createElement('span');
  headline.className = 'pantry-row__headline';
  const name = document.createElement('span');
  name.className = 'list-row__name';
  name.textContent = product.name;
  const badges = document.createElement('span');
  badges.className = 'pantry-row__badges';
  if (out) {
    const badge = document.createElement('span');
    badge.className = 'pantry-badge pantry-badge--danger';
    badge.textContent = t('pantry.badgeOut');
    badges.appendChild(badge);
  }
  headline.append(name);
  const meta = document.createElement('span');
  meta.className = 'list-row__meta pantry-row__meta';
  const quantity = document.createElement('span');
  quantity.className = 'pantry-row__quantity';
  quantity.textContent = quantityText({ quantity: 0, unit: product.unit });
  meta.append(quantity, badges);
  // The minimum is the second half of the meta line, like a batch row's
  // best-before and place (whereEl): "0 pcs · Out of stock · min. 3 pcs",
  // and on a narrow row with the badge it moves to a line of its own.
  if (hasPantryMinimum(product.minQuantity)) {
    const min = document.createElement('span');
    min.className = 'pantry-product__min';
    min.textContent = ` · ${t('pantry.minimumShort', { quantity: quantityText({ quantity: product.minQuantity, unit: product.unit }) })}`;
    meta.appendChild(whereEl([min]));
  }
  main.append(headline, meta);
  row.appendChild(main);

  // Der Warenkorb schreibt in den EINKAUF: gefragt wird dessen Recht (#1265).
  const cartAllowed = product.id != null && mayTransferPantryToShopping();
  if (cartAllowed || deletable) {
    const actions = productCartActions(product, { cart: cartAllowed });
    if (deletable) {
      actions.insertAdjacentHTML('beforeend', rowMenuHtml({
        id: `pantry-product-menu-${product.id}`,
        label: t('common.moreActionsNamed', { name: product.name }),
        items: [{ action: 'delete-product', id: product.id, icon: 'trash-2', label: t('common.delete'), danger: true }],
      }));
    }
    row.appendChild(actions);
  }

  li.appendChild(row);
  return li;
}

/**
 * The actions zone of a product row: the cart slot, with the cart when the
 * product is low or out. The cart hands the PRODUCT over (`pantry_product_id`)
 * with its shortfall over all batches. `cart: false` keeps the slot empty (no
 * right to write Shopping), for a row that still needs the zone for its menu.
 */
function productCartActions(product: PantryProductItem, { cart: withCart = true }: { cart?: boolean } = {}): HTMLElement {
  const actions = document.createElement('div');
  actions.className = 'list-row__actions pantry-product__actions';
  const cartSlot = document.createElement('div');
  cartSlot.className = 'pantry-row__cart-slot';
  if (withCart && product.id != null && (product.stock.out || product.stock.low)) {
    const cart = cartEl(product);
    cart.dataset.action = 'to-shopping-product';
    cart.dataset.productId = String(product.id);
    cartSlot.appendChild(cart);
  }
  actions.appendChild(cartSlot);
  return actions;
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

/** A product as productEl draws it, found by its key (after a step). */
export function productEntryOf(key: string): PantryProductItem | null {
  const byProduct = batchesByProduct();
  const batches: PantryItem[] = (byProduct.get(key) ?? []).filter((b: PantryItem) => !pendingDeletes.has(b.id));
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
  const batches: PantryItem[] = (batchesByProduct().get(key) ?? []).filter((b: PantryItem) => !pendingDeletes.has(b.id));
  if (!batches.length || !pantryMod._container) return;
  const text = productTotalText(productTotal(batches), item.unit);
  const head = `.pantry-product[data-product-key="${key}"] > .pantry-product__row`;
  for (const el of pantryMod._container.querySelectorAll(`${head} .pantry-product__total`)) el.textContent = text;
  for (const el of pantryMod._container.querySelectorAll(`${head} .pantry-product__where`)) el.textContent = productWhereText(batches);
  const entry = productEntryOf(key);
  for (const el of pantryMod._container.querySelectorAll(`${head} .pantry-product__badges`)) fillProductBadge(el, batches, entry?.stock);
  if (entry) {
    for (const el of pantryMod._container.querySelectorAll(`${head} .pantry-product__actions`)) el.replaceWith(productCartActions(entry));
  }
  for (const el of pantryMod._container.querySelectorAll(`.pantry-row[data-product-key="${key}"] .pantry-row__total`)) {
    el.textContent = ` · ${text}`;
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

  if (window.lucide) window.lucide.createIcons({ el: row });
}
