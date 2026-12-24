/**
 * What the list shows: search, deadline filter, category chip and its address, the grouping.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { t } from '/i18n.js';
import { hasUpcomingDeadline } from '/utils/inventory-warranty.ts';
import { state } from './state.ts';
import { itemCategoryLabel } from './common.ts';
import type { InventoryItem, InventoryLocation, ItemGroup } from './types.ts';

function matchesQuery(item: InventoryItem) {
  if (!state.query) return true;
  const q = state.query.toLowerCase();
  return [item.name, item.brand, item.model, item.serial_number]
    .some((v) => v && String(v).toLowerCase().includes(q));
}

function matchesAttentionFilter(item: InventoryItem) {
  return !state.filterAttention || hasUpcomingDeadline(item);
}

// --------------------------------------------------------
// EINE LISTE, DIE KATEGORIE IST EIN FILTER (Critique R17, E3)
//
// Bis R17 war `/inventory` eine Kategorienliste ohne einen einzigen Gegenstand
// (1280x800: vier Zeilen, 460px leer, zwei Klicks bis zum Detail) und
// `/inventory?category=<key>` eine zweite Ebene mit eigenem Kopf. Jetzt steht
// links IMMER die Liste aller Gegenstaende, nach Kategorie gruppiert, darueber
// die Kategorien als Filter-Chips; rechts das Detail. Mobil dieselbe Liste,
// das Detail als Blatt.
//
// Die Adresse bleibt, wie sie war: `?category=<key>` waehlt den Chip vor,
// `?open=<id>` die Auswahl (utils/master-detail.ts). Ein Chip ist ein Filter
// und kein Schritt fuer die Zurueck-Taste - er ERSETZT die Adresse. Der
// Baustein bekommt ueber `mdAddress` gesagt, dass jeder Filterstand dieselbe
// Seite ist - sonst hielte er eine andere Kategorie fuer eine fremde Adresse,
// und der Router zeichnete bei jedem Zurueck die ganze Seite neu.
// --------------------------------------------------------

export const INVENTORY_PATH = '/inventory';

/** Die Kategorie, die die Adresse nennt (`null` = alle). */
export function categoryFromAddress(loc: { search?: string } | undefined = globalThis.location) {
  return new URLSearchParams(loc?.search ?? '').get('category');
}

function inventoryHref({ category = null, open = null }: { category?: string | null; open?: string | number | null } = {}) {
  const params = new URLSearchParams();
  if (category) params.set('category', category);
  if (open != null && open !== '') params.set('open', String(open));
  const query = params.toString();
  return query ? `${INVENTORY_PATH}?${query}` : INVENTORY_PATH;
}

/**
 * Den Filterstand in die Adresse schreiben - ersetzt, nie gestapelt. `path` im
 * State, weil der Router ihn bei popstate liest.
 */
export function writeFilterAddress({ category = state.activeCategory, open = null }: { category?: string | null; open?: string | number | null } = {}) {
  const hist = globalThis.history;
  if (typeof hist?.replaceState !== 'function') return;
  const path = inventoryHref({ category, open });
  hist.replaceState({ ...(hist.state ?? {}), path }, '', path);
}

/** Adresse der Auswahl fuer den Baustein: `?open=` neben dem Filter. */
export const mdAddress = {
  read: (loc: { pathname?: string; search?: string } | null | undefined): string | null | undefined => (loc?.pathname === INVENTORY_PATH ? new URLSearchParams(loc.search ?? '').get('open') : undefined),
  href: (id: string | null) => inventoryHref({ category: state.activeCategory, open: id }),
};

/** Eine Kategorie ist waehlbar, solange ein Gegenstand in ihr steht. */
export function isShownCategory(key: string | null | undefined) {
  return Boolean(key) && state.items.some((item) => item.category === key);
}


/**
 * Zurueck/Vor: der Chip folgt der Adresse. Laeuft am popstate der Seite; die
 * Auswahl zieht die Seite danach selbst aus `?open=` nach (siehe dort).
 * @returns {boolean} ob sich der Filter geaendert hat
 */
export function syncCategoryFromAddress() {
  const key = categoryFromAddress();
  const next = isShownCategory(key) ? key : null;
  if (next === state.activeCategory) return false;
  state.activeCategory = next;
  return true;
}

/** Gleicher Scroll-Container wie shell/router/render-page.ts bei echten Routenwechseln
 *  (#main-content) - ein anderer Filter beginnt oben. */
export function scrollListToTop() {
  const main = globalThis.document?.getElementById('main-content');
  if (main) main.scrollTop = 0;
}

/**
 * Kategorien als Chips, in der Reihenfolge von state.categories; eine
 * Kategorie ohne Gegenstand bekommt keinen (wie sie keine Gruppe bekommt), ein
 * Gegenstand mit einer Kategorie, die es nicht mehr gibt, behaelt seinen ueber
 * `category_name` am Gegenstand selbst (wie groupItemsByCategory).
 * @returns {{key: string, name: string, count: number}[]}
 */
export function categoryChips() {
  return groupItemsByCategory(state.items).map((g) => ({ key: g.key, name: g.name, count: g.items.length }));
}


/**
 * Gruppiert nach Kategorie, in der Reihenfolge von state.categories
 * (DB-Sortierung), unbekannte Kategorien ans Ende - gleiches Muster wie
 * public/pages/shopping.js#groupItemsByCategory. Anders als dort liefert
 * die API bereits category_name je Item mit (JOIN gegen inventory_categories).
 * Der Gruppentitel traegt kein Zeichen (R23, D10); das Kategorie-Icon steht
 * im Kategorie-Verwalter und in der Auswahl.
 */
function groupItemsByCategory(items: InventoryItem[]): ItemGroup[] {
  const grouped = new Map<string, ItemGroup>();
  for (const item of items) {
    if (!grouped.has(item.category)) {
      grouped.set(item.category, { key: item.category, name: itemCategoryLabel(item), items: [] });
    }
    grouped.get(item.category)!.items.push(item);
  }
  const orderedKeys = state.categories.map((c) => c.key);
  const known = orderedKeys.filter((k) => grouped.has(k));
  const unknown = [...grouped.keys()].filter((k) => !orderedKeys.includes(k));
  return [...known, ...unknown].map((k) => grouped.get(k)!);
}

/**
 * Nachschau von jeder Orts-ID (Wurzel UND Unterort) auf ihre TOP-LEVEL-Wurzel -
 * Grundlage der flachen Orts-Gruppierung (ein Level, wie bei Kategorien). Ein
 * Unterort zaehlt zu seiner Wurzel, nicht zu sich selbst (Design-Doc §2:
 * "Keller", nicht "Keller · Regal 2").
 */
function topLevelLocationLookup() {
  const map = new Map<number, InventoryLocation>();
  for (const root of state.locations) {
    map.set(root.id, root);
    for (const child of root.subcategories || []) {
      map.set(child.id, root);
    }
  }
  return map;
}

/**
 * Gruppiert nach Top-Level-Ort, ortlose Gegenstaende in einer eigenen
 * "Unlocated"-Gruppe am Ende - gleiche Form wie groupItemsByCategory, damit
 * renderGroupedItems beide Gruppierungen unverändert rendern kann.
 */
function groupItemsByLocation(items: InventoryItem[]): ItemGroup[] {
  const lookup = topLevelLocationLookup();
  const UNLOCATED_KEY = '__unlocated__';
  const grouped = new Map<string, ItemGroup>();
  for (const item of items) {
    const root = item.location_id != null ? lookup.get(item.location_id) : null;
    const key = root ? String(root.id) : UNLOCATED_KEY;
    if (!grouped.has(key)) {
      grouped.set(key, { key, name: root ? root.name : t('inventory.unlocated'), items: [] });
    }
    grouped.get(key)!.items.push(item);
  }
  // Kein "unbekannt"-Zweig wie bei groupItemsByCategory noetig: jeder Key in
  // `grouped` ist entweder eine echte Wurzel-ID (aus topLevelLocationLookup)
  // oder UNLOCATED_KEY - ein dritter Fall existiert strukturell nicht.
  const orderedKeys = state.locations.map((r) => String(r.id));
  const known = orderedKeys.filter((k) => grouped.has(k));
  const result = known.map((k) => grouped.get(k)!);
  if (grouped.has(UNLOCATED_KEY)) result.push(grouped.get(UNLOCATED_KEY)!);
  return result;
}


/**
 * Was die Liste zeigt: unter „Alle" jeder Gegenstand in der Gruppe seiner
 * Kategorie, unter einem Chip nur dessen Kategorie, nach Ort gruppiert. Suche
 * und Fristen-Filter greifen darin. Leer = nichts trifft.
 */
export function visibleGroups(): ItemGroup[] {
  const inCategory = state.activeCategory != null;
  const scoped = inCategory ? state.items.filter((item) => item.category === state.activeCategory) : state.items;
  const filtered = scoped.filter((item) => matchesQuery(item) && matchesAttentionFilter(item));
  if (!filtered.length) return [];
  return inCategory ? groupItemsByLocation(filtered) : groupItemsByCategory(filtered);
}
