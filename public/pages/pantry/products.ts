/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { t } from '/i18n.js';
import { DEFAULT_CATEGORY_NAME, categoryLabel } from '/utils/shopping-categories.ts';
import { locationLabel } from '/utils/pantry-locations.ts';
import { normalizePantryQuantity } from '/shared/pantry-units.ts';
import { fuzzyScore, isCloseMatch } from '/utils/fuzzy.ts';
import { matchesPantryFilter, pantryItemStatus, pantryProductStock, pantryStockStatus } from '/utils/pantry-status.ts';
import { state, pendingDeletes, pendingProductDeletes } from './state.ts';
import { withIntent, quantityText, expiryBadge, stockBadge } from './format.ts';
import type { PantryHold, PantryItem, PantryProduct, PantryBadge, PantryProductEntry, PantryProductSection, PantryStock } from './types.ts';

/**
 * The batches the page shows, with the intent of a step still in its debounce
 * window. One in its undo window stays in `state.items` until the delete
 * commits, but for the person it is gone: every list and count reads from here,
 * so a redraw in the window does not bring it back (#3853).
 */
export function presentItems(): PantryItem[] {
  return state.items.filter((i) => !pendingDeletes.has(i.id)).map(withIntent);
}

/**
 * The stock of every product as the rows show it: with the intent of a step
 * still in its debounce window, and without a batch in its undo window.
 */
export function productStock(): Map<string, PantryStock> {
  return pantryProductStock(presentItems(), state.products) as Map<string, PantryStock>;
}

// --------------------------------------------------------
// Search
// --------------------------------------------------------

/** Below this many characters a scattered match says nothing: "ei" is in half of all names. */
const FUZZY_MIN_CHARS = 3;

interface PantrySearch {
  /** Does the product name (or the name of a batch) match? */
  name: (name: string | null | undefined) => boolean;
  /** Does the batch match: its name and, for a query found as typed, its note or place? */
  item: (item: PantryItem) => boolean;
  /** Orders fuzzy matches, better ones higher; 0 for every name when the query is found as typed. */
  score: (name: string) => number;
  /** Nothing holds the query as typed; the matches are only similar names (#3842). */
  similar: boolean;
}

/**
 * The active search, or null without one. A query is looked up as typed, in
 * name, note and place. Only when the WHOLE pantry holds no such match does it
 * fall back to names with the typed characters in order ("mlch" finds "Milch"),
 * close together (isCloseMatch, #3842).
 * The whole pantry and not the filtered part: otherwise "milch" under
 * "Expired" would list other products as soon as no milk has expired. Notes
 * and places stay out of the fallback: "eier" is scattered over "Gefrierschrank".
 */
function activeSearch(): PantrySearch | null {
  const q = state.query.toLowerCase();
  if (!q) return null;
  const name = (value: string | null | undefined) => Boolean(value?.toLowerCase().includes(q));
  const item = (batch: PantryItem) => name(batch.name) || name(batch.notes)
    || Boolean(batch.location_name && name(locationLabel(batch.location_name)));
  const typed: PantrySearch = { name, item, score: () => 0, similar: false };
  if ([...q].length < FUZZY_MIN_CHARS) return typed;
  const found = presentItems().some((batch) => !(batch.product_id != null && pendingProductDeletes.has(batch.product_id)) && item(batch))
    || state.products.some((product) => !pendingProductDeletes.has(product.id) && name(product.name));
  if (found) return typed;
  const fuzzy = (value: string | null | undefined) => isCloseMatch(q, value);
  return { name: fuzzy, item: (batch) => fuzzy(batch.name), score: (value) => fuzzyScore(q, value), similar: true };
}

/** Does the active search show similar names only (#3842)? */
export function similarNamesOnly(): boolean {
  return activeSearch()?.similar ?? false;
}

// --------------------------------------------------------
// Auswahl / Gruppierung
// --------------------------------------------------------

/** The storage location of a place chip ("place:3"), or null for the other filters. */
export function placeFilterId(filter: string | null = state.filter): number | null {
  const match = /^place:(\d+)$/.exec(String(filter ?? ''));
  return match ? Number(match[1]) : null;
}

export function visibleItems(): PantryItem[] {
  const search = activeSearch();
  const place = placeFilterId();
  // Gefiltert wird nach dem, was die Zeile ZEIGT - sonst faellt ein Artikel aus
  // „Fast leer", waehrend die Zeile ihn noch dort zeigt.
  const stock = state.filter === 'low' ? productStock() : null;
  return presentItems().filter((item) => {
    // A product deleted with its batches is gone in its undo window (#1448, step 5).
    if (item.product_id != null && pendingProductDeletes.has(item.product_id)) return false;
    // A place chip (#1448) asks "what is in the freezer?": the batches there.
    if (place != null ? item.location_id !== place : !matchesPantryFilter(item, state.filter, state.todayKey, stock as any)) return false;
    return !search || search.item(item);
  });
}

/**
 * Mit einem Ablauf-Filter eine flache, nach Dringlichkeit sortierte
 * Chargenliste: die Chips fragen „welche Packung", und die Antwort ist eine
 * Charge. Der Ort steht in der Meta-Zeile, bei mehreren Chargen eines Produkts
 * auch dessen Summe. "Running low" lists products instead (lowProducts).
 */
export function flatItems(items: PantryItem[]): PantryItem[] {
  const flat = [...items];
  if (placeFilterId() != null) {
    // A place lists its batches like the page lists products: by name, then
    // best-before (none last), then id.
    flat.sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''), undefined, { sensitivity: 'base' })
      || (a.expires_on ? 0 : 1) - (b.expires_on ? 0 : 1)
      || String(a.expires_on ?? '').localeCompare(String(b.expires_on ?? ''))
      || a.id - b.id);
  } else if (state.filter === 'expired' || state.filter === 'soon') {
    flat.sort((a, b) => String(a.expires_on).localeCompare(String(b.expires_on)));
  } else {
    flat.sort((a, b) => Number(a.quantity) - Number(b.quantity));
  }
  return flat;
}

/** The product a batch belongs to; a batch without one stands for itself. */
export function productKeyOf(item: PantryItem): string {
  return item.product_id != null ? `p${item.product_id}` : `b${item.id}`;
}

/** Every batch of the household per product, as the rows show them. */
export function batchesByProduct(): Map<string, PantryItem[]> {
  const byProduct = new Map<string, PantryItem[]>();
  for (const item of presentItems()) {
    const key = productKeyOf(item);
    if (!byProduct.has(key)) byProduct.set(key, []);
    byProduct.get(key)!.push(item);
  }
  return byProduct;
}

/** Sum of the batches' quantities, as the product's total. */
export function productTotal(batches: PantryItem[]): number {
  return normalizePantryQuantity(batches.reduce((sum, b) => sum + Number(b.quantity || 0), 0), { fallback: 0 });
}

/** "4 l in all": the total in the product's unit, inflected like a row's quantity. */
export function productTotalText(total: number, unit: string | undefined): string {
  return t('pantry.productTotal', { quantity: quantityText({ quantity: total, unit }) });
}

/**
 * "2 places", or "2 batches · Pantry cupboard" when all share one place. The
 * separator before it is a node of its own (whereMarkup), so a step that rewrites
 * the text (refreshProductTotals) leaves it alone.
 */
export function productWhereText(batches: PantryItem[]): string {
  const places = new Set(batches.map((b) => b.location_id ?? 'none')).size;
  return places > 1
    ? t('pantry.productPlaces', { count: places })
    : `${t('pantry.productBatches', { count: batches.length })} · ${placeText(batches[0])}`;
}

/**
 * The most urgent expiry among a product's batches, as the batch row says it
 * ("Expired yesterday", "3 days left"): the earliest best-before date that is
 * expired or soon, so expired beats soon.
 */
function productExpiryBadge(batches: PantryItem[]): PantryBadge | null {
  const urgent = batches
    .filter((b) => b.expires_on && pantryItemStatus(b, state.todayKey).expiry)
    .sort((a, b) => String(a.expires_on).localeCompare(String(b.expires_on)));
  return urgent.length ? expiryBadge(urgent[0]) : null;
}

/**
 * The badges of a product row (none when nothing is urgent): the most urgent
 * expiry of its batches and the product's own "Running low" or "Out of stock",
 * the same pair a single row carries.
 */
export function productBadges(batches: PantryItem[], stock: PantryStock | null | undefined): Array<PantryBadge | null> {
  return [productExpiryBadge(batches), stockBadge(stock)];
}

/**
 * Without a filter the page lists PRODUCTS, in sections by category (#1448,
 * step 2): "the total on top and the batches underneath" (discussion #1077).
 * Category, not place: a product with batches in the fridge and the cellar has
 * one place in the list only this way, and the food / household view (#1756)
 * keys on the same category. The place moves into the row.
 *
 * A product is shown whole when its name, or the name, note or place of one of
 * its batches, matches the search. A product without batches (it outlives its
 * last one) is listed with its name only. Sections follow the category order
 * of Shopping (`sort_order`), a category without a known entry goes last, and
 * no category means the default one ("Other"). Products sort by name like the
 * server sorts batches (case-insensitive); batches by place order, best-before
 * (none last) and id. When the search fell back to fuzzy matches, the closest
 * name leads its section; the sections keep their order.
 *
 * @returns {PantryProductSection[]}
 */
export function productSections(matching: PantryItem[]): PantryProductSection[] {
  const products = productEntries(matching);
  const search = activeSearch();
  const score = new Map(products.map((p): [PantryProductEntry, number] => [p, search?.score(p.name) ?? 0]));

  const catOrder = new Map<string, number>(state.categories.map((c, idx): [string, number] => [c.name, idx]));
  const sections = new Map<string, PantryProductEntry[]>();
  for (const product of products) {
    if (!sections.has(product.category)) sections.set(product.category, []);
    sections.get(product.category)!.push(product);
  }
  const rank = (name: string) => catOrder.get(name) ?? state.categories.length;
  const nameOrder = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });
  return [...sections.entries()]
    .sort(([a], [b]) => (rank(a) - rank(b)) || nameOrder(a, b))
    .map(([category, list]) => ({
      key: category,
      label: categoryLabel(category),
      products: list.sort((a, b) => (score.get(b)! - score.get(a)!) || nameOrder(a.name, b.name) || ((a.id ?? 0) - (b.id ?? 0))),
    }));
}

/**
 * The "Running low" chip lists PRODUCTS (#1448, step 3): it answers "what do I
 * need to buy", and low and out are the product's. Out first, then the
 * lowest share of the minimum (total / minimum, so 1 l of 5 l comes before
 * 2 of 3 cans: units do not compare), then by name; each one in the shape of the unfiltered list
 * (one batch: its row, several: the product row with its batches, none: the
 * empty product). The search narrows it like the unfiltered list.
 *
 * `hold` is the product whose stepper is in use (#3845): it stays at its
 * index, also when it is no longer low.
 */
export function lowProducts(hold: PantryHold | null = null): PantryProductEntry[] {
  const search = activeSearch();
  const matching = presentItems().filter((item) => !search || search.item(item));
  const nameOrder = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });
  // A low product has a minimum above 0 (out wins at 0), so the share is defined.
  const share = (p: PantryProductEntry) => (p.stock.out ? 0 : p.stock.total / Number(p.stock.min));
  const entries = productEntries(matching);
  const low = entries
    .filter((product) => product.stock.low || product.stock.out)
    .sort((a, b) => (Number(b.stock.out) - Number(a.stock.out))
      || (share(a) - share(b))
      || nameOrder(a.name, b.name));
  const held = hold && entries.find((product) => product.key === hold.key);
  if (!held) return low;
  const others = low.filter((product) => product !== held);
  others.splice(hold.index, 0, held);
  return others;
}

/**
 * The products the matching batches belong to, and the products without
 * batches whose name matches the search; each with its batches in display
 * order and its stock (pantryProductStock).
 */
function productEntries(matching: PantryItem[]): PantryProductEntry[] {
  const byProduct = batchesByProduct();
  const stock = productStock();
  const known = new Map<string, PantryProduct>(state.products.map((p): [string, PantryProduct] => [`p${p.id}`, p]));
  const search = activeSearch();
  const keys = new Set(matching.map(productKeyOf));
  for (const p of state.products) {
    if (pendingProductDeletes.has(p.id)) continue;
    if (!byProduct.has(`p${p.id}`) && (!search || search.name(p.name))) keys.add(`p${p.id}`);
  }
  // Nor one deleted with its batches, while its undo window runs (step 5).
  for (const id of pendingProductDeletes) keys.delete(`p${id}`);

  const placeOrder = new Map<number, number>(state.locations.map((loc, idx): [number, number] => [loc.id, idx]));
  const last = state.locations.length;
  const placeRank = (item: PantryItem) => (item.location_id == null ? last + 1 : (placeOrder.get(item.location_id) ?? last));
  // Best-before ascending, a batch without a date after the dated ones.
  const dateRank = (a: PantryItem, b: PantryItem) => (a.expires_on ? 0 : 1) - (b.expires_on ? 0 : 1)
    || String(a.expires_on ?? '').localeCompare(String(b.expires_on ?? ''));
  const byBatchOrder = (a: PantryItem, b: PantryItem) => (placeRank(a) - placeRank(b)) || dateRank(a, b) || (a.id - b.id);

  return [...keys].map((key) => {
    const batches = [...(byProduct.get(key) ?? [])].sort(byBatchOrder);
    const product = known.get(key);
    const first = batches[0];
    return {
      key,
      id: product?.id ?? null,
      name: product?.name ?? first?.name ?? '',
      unit: product?.unit ?? first?.unit,
      category: product?.category || first?.category || DEFAULT_CATEGORY_NAME,
      minQuantity: product ? (product.min_quantity ?? null) : (first?.min_quantity ?? null),
      batches,
      stock: (stock.get(key) ?? pantryStockStatus(0, null)) as PantryStock,
      // Matched through a batch only (a place, a note): open it, so the hit is
      // visible. The remembered state stays as it is.
      openForSearch: search !== null && batches.length > 1 && !search.name(product?.name ?? first?.name),
    };
  });
}

/** The place of a batch as the row names it. */
export function placeText(item: PantryItem): string {
  return item.location_name ? locationLabel(item.location_name) : t('pantry.unlocated');
}

/**
 * The products `product` can be merged into (#1448, step 5): the others in the
 * same unit, by name. The server adds up only one unit, so the menu offers
 * "Merge" only when this list has one.
 */
export function mergeTargets(product: PantryProduct): PantryProduct[] {
  return state.products
    .filter((p) => p.id !== product.id && p.unit === product.unit && !pendingProductDeletes.has(p.id))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id - b.id);
}
