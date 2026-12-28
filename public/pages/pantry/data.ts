/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { api } from '/api.js';
import { pantryMod, state, settledAt } from './state.ts';
import type { PantryShoppingList } from './types.ts';

// --------------------------------------------------------
// Laden
// --------------------------------------------------------
/**
 * Reads the list. Resolves with the number of this load once it is in the
 * state, or null when a newer load was there first and this one was dropped
 * (an unknown batch settles only from a load started after its mark, #3339/7).
 */
export async function loadPantry(): Promise<number | null> {
  const startedAt = ++pantryMod._pantryLoadSeq;
  const res = await api.get('/pantry');
  // Wer aelter ist als das, was schon steht, fasst den Stand nicht mehr an.
  if (startedAt < pantryMod._pantryAppliedLoad) return null;
  pantryMod._pantryAppliedLoad = startedAt;
  // Anders als der Einkauf liest der Vorrat mit `api.get`: `/pantry` steht
  // NICHT in `API_CACHE_WHITELIST` (sw.js), es gibt hier also keine Antwort aus
  // dem Cache. Haelt der Guard in `test-frontend-audit.js` fest.

  // EIN BESTAETIGTER ARTIKEL WIRD VON EINER AELTEREN ANTWORT NICHT
  // ZURUECKGEDREHT - alles andere an ihr wird gebraucht und landet.
  const vorherige = new Map(state.items.map((i) => [i.id, i]));
  const frisch = res.data ?? [];
  for (const item of frisch) {
    const bestaetigt = settledAt.get(item.id);
    if (bestaetigt != null && bestaetigt >= startedAt) {
      const alt = vorherige.get(item.id);
      if (alt) {
        item.quantity = alt.quantity;
        if (alt.version != null) item.version = alt.version;
      }
    }
  }
  state.items = frisch;
  state.products = res.products ?? [];
  state.locations = res.locations ?? [];
  state.categories = res.categories ?? [];
  return startedAt;
}

/** Einkaufslisten nachladen (erst wenn eine Übergabe ansteht). */
export async function ensureLists(): Promise<PantryShoppingList[]> {
  if (state.lists) return state.lists;
  const res = await api.get('/shopping');
  state.lists = res.data ?? [];
  return state.lists as PantryShoppingList[];
}
