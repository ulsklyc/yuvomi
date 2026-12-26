/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { DEFAULT_CATEGORY_NAME } from '/utils/shopping-categories.ts';
import { t } from '/i18n.js';
import { state } from './state.ts';
import { checkedOf, heldRows } from './sync.ts';
import type { ShopFilter, ShoppingItem } from './types.ts';

// --------------------------------------------------------
// Konstanten
// --------------------------------------------------------

/** Kategorienamen in DB-Reihenfolge. */
function categoryNames() {
  return state.categories.map((c) => c.name);
}

// --------------------------------------------------------
// Hilfsfunktionen
// --------------------------------------------------------

function groupItemsByCategory(items: ShoppingItem[]) {
  const grouped: Record<string, ShoppingItem[]> = {};
  for (const item of items) {
    const cat = item.category || (state.categories[0]?.name ?? DEFAULT_CATEGORY_NAME);
    (grouped[cat] = grouped[cat] || []).push(item);
  }
  // In DB-Reihenfolge zurückgeben; unbekannte Kategorien ans Ende
  const names   = categoryNames();
  const known   = names.filter((c) => grouped[c]).map((c) => [c, grouped[c]]);
  const unknown = Object.keys(grouped).filter((c) => !names.includes(c)).map((c) => [c, grouped[c]]);
  return [...known, ...unknown] as [string, ShoppingItem[]][];
}

/** Die Kategorie, unter der ein Artikel steht - dieselbe Regel wie beim Gruppieren. */
export function categoryOf(item: ShoppingItem) {
  return item.category || (state.categories[0]?.name ?? DEFAULT_CATEGORY_NAME);
}

/** Handsortierung, dann Eingabereihenfolge - wie `loadListItems` auf dem Server, ohne `is_checked`. */
export function byRank(a: ShoppingItem, b: ShoppingItem) {
  return (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.id - b.id;
}

/** ID des geplanten Ladens, sofern er noch in `state.stores` existiert, sonst null (#2825). */
export function plannedStoreIdOf(item: ShoppingItem): number | null {
  const id = item?.planned_store_id;
  if (id == null) return null;
  return state.stores.some((st) => st.id === id) ? id : null;
}

/** Stabiler Gruppenschluessel fuer den geplanten Laden eines Artikels (#2825). */
export function plannedStoreGroupKey(item: ShoppingItem): string {
  const id = plannedStoreIdOf(item);
  return id == null ? 'none' : `store:${id}`;
}

/** Filtert Artikel nach dem gewaehlten Laden-Filter (#2825). */
export function filterItemsByShop(items: ShoppingItem[], filter: ShopFilter = state.shopFilter): ShoppingItem[] {
  if (filter === 'all') return items;
  if (filter === 'none') return items.filter((i) => plannedStoreIdOf(i) == null);
  return items.filter((i) => plannedStoreIdOf(i) === filter);
}

/** Sortierposition der Kategorie in Gang-Reihenfolge (`shopping_categories.sort_order`). */
function categoryPositionMap(): Map<string, number> {
  return new Map(categoryNames().map((name, idx) => [name, idx]));
}

/**
 * Die Liste in der Ansicht „Nach Laden" (#2825): offene Artikel zuerst nach
 * geplantem Laden (Reihenfolge wie in `state.stores`, ohne Laden am Ende),
 * innerhalb jedes Ladens in Gang-Reihenfolge und Handsortierung (`byRank`).
 * Abgehakte Artikel bleiben im gemeinsamen Abschnitt am Ende.
 */
export function listShopSections(items: ShoppingItem[]) {
  const catPos = categoryPositionMap();
  const fallbackPos = catPos.size;
  const byAisleAndRank = (a: ShoppingItem, b: ShoppingItem) =>
    (catPos.get(categoryOf(a)) ?? fallbackPos) - (catPos.get(categoryOf(b)) ?? fallbackPos) || byRank(a, b);
  const inTicked = (i: ShoppingItem) => (heldRows.has(i.id) ? heldRows.get(i.id) : Boolean(checkedOf(i)));

  const openByKey = new Map<string, ShoppingItem[]>();
  for (const st of state.stores) openByKey.set(`store:${st.id}`, []);
  openByKey.set('none', []);

  for (const item of items) {
    if (inTicked(item)) continue;
    const key = plannedStoreGroupKey(item);
    const bucket = openByKey.get(key) ?? [];
    bucket.push(item);
    openByKey.set(key, bucket);
  }

  const groups: [string, string, ShoppingItem[]][] = [];
  for (const st of state.stores) {
    const key = `store:${st.id}`;
    const members = (openByKey.get(key) ?? []).sort(byAisleAndRank);
    groups.push([key, st.name, members]);
  }
  const noneMembers = (openByKey.get('none') ?? []).sort(byAisleAndRank);
  groups.push(['none', t('shopping.shopFilterNone'), noneMembers]);

  const ticked = items.filter(inTicked).sort(byAisleAndRank);
  return { groups, ticked };
}

/**
 * Die Liste in ihren zwei Teilen (#1816): je Kategorie die OFFENEN Artikel,
 * und EIN Abschnitt mit allem Abgehakten am Ende.
 *
 * Eine Kategorie bleibt auch ohne offenen Artikel in `groups` stehen (leer):
 * ihr Traeger wird gebraucht, sobald einer ihrer abgehakten Artikel
 * zurueckkommt - die Zeile wandert dann an Ort und Stelle, ohne Neuaufbau.
 *
 * Gelesen wird `checkedOf`, also die eigene Absicht vor dem Serverstand: die
 * Zeile steht dort, wo ihr Haken sie zeigt - ausser sie WARTET noch auf die
 * Pause (`heldRows`, siehe `holdPlacement`): dann steht sie, wo sie beim
 * Antippen stand, auch ueber einen Neuaufbau der Liste hinweg.
 */
export function listSections(items: ShoppingItem[]) {
  const all = groupItemsByCategory(items);
  const position = new Map(all.map(([cat], idx) => [cat, idx]));
  const inTicked = (i: ShoppingItem) => (heldRows.has(i.id) ? heldRows.get(i.id) : Boolean(checkedOf(i)));
  const groups = all.map(([cat, members]): [string, ShoppingItem[]] => [cat, members.filter((i: ShoppingItem) => !inTicked(i)).sort(byRank)]);
  const ticked = items.filter(inTicked)
    .sort((a: ShoppingItem, b: ShoppingItem) => position.get(categoryOf(a))! - position.get(categoryOf(b))! || byRank(a, b));
  return { groups, ticked };
}

/**
 * Wohin eine Zeile gehoert: in den Abschnitt „Abgehakt" oder in ihre
 * Kategorie (bzw. ihren Laden in der Ansicht „Nach Laden"), und vor welche
 * Nachbarn. `following` nennt ALLE Artikel, die im Ziel nach ihr stehen - der
 * Aufrufer nimmt den ersten, dessen Zeile dort schon steht (ein Nachbar kann
 * selbst noch unterwegs sein).
 */
export function placementOf(items: ShoppingItem[], id: number) {
  const visible = state.shopFilter === 'all' ? items : filterItemsByShop(items, state.shopFilter);
  const item = visible.find((i: ShoppingItem) => i.id === id);
  if (!item) return null;
  if (state.groupMode === 'shop') {
    const { groups, ticked } = listShopSections(visible);
    const isTicked = ticked.includes(item);
    const shopKey = plannedStoreGroupKey(item);
    const members = isTicked ? ticked : (groups.find(([key]) => key === shopKey)?.[2] ?? []);
    return {
      ticked: isTicked,
      category: categoryOf(item),
      shopKey,
      following: members.slice(members.indexOf(item) + 1).map((i: ShoppingItem) => i.id),
    };
  }
  const { groups, ticked } = listSections(visible);
  const isTicked = ticked.includes(item);
  const category = categoryOf(item);
  const members = isTicked ? ticked : (groups.find(([cat]) => cat === category)?.[1] ?? []);
  return {
    ticked: isTicked,
    category,
    following: members.slice(members.indexOf(item) + 1).map((i: ShoppingItem) => i.id),
  };
}
