/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { state } from './state.ts';
import type { GroupMode, ShopFilter } from './types.ts';

// --------------------------------------------------------
// Laden-Filter & Gruppierung (#2825)
//
// Wie der Einklapp-Zustand pro Haushaltsmitglied und pro Liste im Geraet
// gespeichert (localStorage). Standard ist 'all' bzw. 'aisle', daher wird nur
// eine Abweichung abgelegt.
// --------------------------------------------------------

const SHOP_FILTER_VERSION = 1;
const GROUP_MODE_VERSION = 1;

export function shopFilterStorageKey(userId: number | null, listId: number | null) {
  return `yuvomi:shopping:shopFilter:v${SHOP_FILTER_VERSION}:${userId ?? 'anon'}:${listId}`;
}

export function loadShopFilter(userId: number | null, listId: number | null): ShopFilter {
  try {
    const raw = localStorage.getItem(shopFilterStorageKey(userId, listId));
    if (!raw || raw === 'all') return 'all';
    if (raw === 'none') return 'none';
    const n = Number(raw);
    return Number.isSafeInteger(n) && n > 0 ? n : 'all';
  } catch {
    return 'all';
  }
}

export function saveShopFilter(userId: number | null, listId: number | null, filter: ShopFilter) {
  try {
    if (filter === 'all') localStorage.removeItem(shopFilterStorageKey(userId, listId));
    else localStorage.setItem(shopFilterStorageKey(userId, listId), String(filter));
  } catch { /* Privatmodus/Quota: gilt nur fuer diese Sitzung */ }
}

/** Faellt auf 'all' zurueck, wenn ein gemerkter Laden geloescht wurde. */
export function sanitizeShopFilter(filter: ShopFilter, stores: { id: number }[]): ShopFilter {
  if (typeof filter !== 'number') return filter;
  return stores.some((s) => s.id === filter) ? filter : 'all';
}

export function groupModeStorageKey(userId: number | null, listId: number | null) {
  return `yuvomi:shopping:groupMode:v${GROUP_MODE_VERSION}:${userId ?? 'anon'}:${listId}`;
}

export function loadGroupMode(userId: number | null, listId: number | null): GroupMode {
  try {
    return localStorage.getItem(groupModeStorageKey(userId, listId)) === 'shop' ? 'shop' : 'aisle';
  } catch {
    return 'aisle';
  }
}

export function saveGroupMode(userId: number | null, listId: number | null, mode: GroupMode) {
  try {
    if (mode === 'aisle') localStorage.removeItem(groupModeStorageKey(userId, listId));
    else localStorage.setItem(groupModeStorageKey(userId, listId), mode);
  } catch { /* Privatmodus/Quota: gilt nur fuer diese Sitzung */ }
}

// --------------------------------------------------------
// Abschnitt „Abgehakt": auf oder zu (#1816)
//
// Derselbe Speicherort und derselbe Zuschnitt wie bei den Kategorien darunter
// (localStorage, je Mitglied und Liste). Eine eigene Zeile und kein weiterer
// Schluessel in deren Menge: dort heisst ein Eintrag „zugeklappt" und faellt,
// sobald keine Gruppe mehr zu ihm passt - dieser Abschnitt ist aber von Haus
// aus zu, und gemerkt wird das Gegenteil.
// --------------------------------------------------------

const TICKED_OPEN_VERSION = 1;

export function tickedOpenStorageKey(userId: number | null, listId: number | null) {
  return `yuvomi:shopping:tickedOpen:v${TICKED_OPEN_VERSION}:${userId ?? 'anon'}:${listId}`;
}

export function loadTickedOpen(userId: number | null, listId: number | null) {
  try {
    return localStorage.getItem(tickedOpenStorageKey(userId, listId)) === '1';
  } catch {
    return false;
  }
}

export function saveTickedOpen(userId: number | null, listId: number | null, open: boolean) {
  try {
    if (open) localStorage.setItem(tickedOpenStorageKey(userId, listId), '1');
    else localStorage.removeItem(tickedOpenStorageKey(userId, listId));
  } catch { /* Privatmodus/Quota: der Zustand gilt dann nur fuer diese Sitzung */ }
}

// --------------------------------------------------------
// Kategorie-Einklappen (#1039)
//
// GESPEICHERT WIRD PRO HAUSHALTSMITGLIED UND PRO LISTE, NICHT GETEILT: anders
// als die Aufgaben-Gruppen (eine einzige, ungescopte localStorage-Zeile, #812)
// hat der Einkauf mehrere Listen UND mehrere Nutzer desselben Geraets - eine
// geteilte Zeile haette „Moabit" und „Neukoelln" dieselbe Klapp-Ansicht
// aufgezwungen und einem zweiten Haushaltsmitglied die Gruppen des ersten
// zugeklappt vorgesetzt.
//
// GESPEICHERT WIRD NUR DIE STABILE ID, NICHT DER NAME: eine Kategorie-
// Umbenennung darf den Klapp-Zustand nicht verlieren. Nur Kategorien ohne ID
// (geloescht, oder Altbestand vor der Kategorie-Verwaltung) fallen auf den
// normalisierten Namen zurueck - das einzige, was sie stabil identifiziert.
// --------------------------------------------------------

const COLLAPSED_CATEGORIES_VERSION = 1;

export function collapsedCategoriesStorageKey(userId: number | null, listId: number | null) {
  return `yuvomi:shopping:collapsedCategories:v${COLLAPSED_CATEGORIES_VERSION}:${userId ?? 'anon'}:${listId}`;
}

/** Stabiler Speicherschluessel einer Kategorie: ID wenn bekannt, sonst normalisierter Name. */
export function categoryStorageKey(name: string) {
  const known = state.categories.find((c) => c.name === name);
  return known ? `id:${known.id}` : `name:${String(name ?? '').trim().toLowerCase()}`;
}

export function loadCollapsedCategories(userId: number | null, listId: number | null): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(collapsedCategoriesStorageKey(userId, listId)) ?? 'null');
    if (!raw || raw.version !== COLLAPSED_CATEGORIES_VERSION || !Array.isArray(raw.collapsed)) {
      return new Set<string>();
    }
    return new Set<string>(raw.collapsed.filter((key: string) => typeof key === 'string'));
  } catch {
    // Privatmodus/kaputtes JSON/Quota: die Gruppen starten dann offen, statt
    // die Seite an einem defekten Speicherwert scheitern zu lassen.
    return new Set();
  }
}

export function saveCollapsedCategories(userId: number | null, listId: number | null, collapsedSet: Set<string>) {
  try {
    localStorage.setItem(
      collapsedCategoriesStorageKey(userId, listId),
      JSON.stringify({ version: COLLAPSED_CATEGORIES_VERSION, collapsed: [...collapsedSet] }),
    );
  } catch { /* Privatmodus/Quota: der Zustand gilt dann nur fuer diese Sitzung */ }
}

/**
 * Entfernt Schluessel, die zu keiner der GERADE gerenderten Gruppen mehr
 * gehoeren (geloeschte Kategorie, oder die letzte Zeile einer unbekannten
 * Kategorie ist weg). Laeuft erst, NACHDEM Listen- und Kategorie-Metadaten
 * vollstaendig geladen sind - vorher liesse sich „gehoert nicht mehr dazu"
 * nicht von „ist nur noch nicht geladen" unterscheiden.
 */
export function pruneCollapsedCategories(groups: [string, ...unknown[]][]) {
  const validKeys = new Set(groups.map(([cat]) => categoryStorageKey(cat)));
  let changed = false;
  for (const key of [...state.collapsedCategories]) {
    if (!validKeys.has(key)) {
      state.collapsedCategories.delete(key);
      changed = true;
    }
  }
  if (changed) saveCollapsedCategories(state.currentUserId, state.activeListId, state.collapsedCategories);
}
