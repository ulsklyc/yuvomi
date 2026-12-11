/**
 * Loading locations, categories and items into the state.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { api } from '/api.js';
import { state, pendingItemDeletes } from './state.ts';


export async function loadLocations() {
  const res = await api.get('/inventory/locations');
  state.locations = res.data;
}

export async function loadCategories() {
  const res = await api.get('/inventory/categories');
  state.categories = res.data;
}

export async function loadItems() {
  const res = await api.get('/inventory/items');
  state.items = (res.data ?? []).filter((entry) => !pendingItemDeletes.has(entry.id));
}
