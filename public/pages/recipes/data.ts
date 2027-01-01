/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { api } from '/api.js';
import { mealTypeList } from '/utils/meal-types.ts';
import { state, _pendingDeleteIds } from './state.ts';
import { isModuleDisabled } from '/shell/modules.ts';

/** Die Rezepte der Liste: ohne die, deren Loeschen gerade laeuft. */
export function listedRecipes() {
  return state.recipes.filter((r) => !_pendingDeleteIds.has(r.id));
}

// Client-seitige Suche über Titel, Notizen, Zubereitung und Zutaten (Audit A1-21):
// die Rezeptliste ist vollständig geladen, ein Server-Roundtrip wäre Umweg.
export function filteredRecipes() {
  const q = state.query.toLowerCase();
  return listedRecipes().filter((r) => {
    if (state.sourceFilter !== 'all' && r.source !== state.sourceFilter) return false;
    if (state.cookableOnly && r.cookability?.status !== 'ready') return false;
    if (!q) return true;
    return r.title?.toLowerCase().includes(q)
      || r.notes?.toLowerCase().includes(q)
      || r.preparation?.toLowerCase().includes(q)
      || (r.ingredients ?? []).some((i) => i.name?.toLowerCase().includes(q));
  });
}

export function mealCategories() {
  return state.categories.filter((c) => c.name !== 'Haushalt' && c.name !== 'Drogerie');
}

export function mealTypeOptions() {
  return mealTypeList().map(({ key, label }) => ({ key, label }));
}

/**
 * Der Ladefehler bleibt im Modul, statt aus `render()` heraus zu propagieren.
 *
 * Vorher hatte diese Funktion als einzige der vier Küchen-Loader kein
 * try/catch: ein HTTP 500 auf `/recipes` riss die gesamte App in den globalen
 * Fehlerbildschirm - Navigation weg, die drei anderen Tabs unerreichbar, obwohl
 * nur eine Liste fehlte (Critique P0, 2026-07-30). Ein Modul, das seine Daten
 * nicht bekommt, darf höchstens sich selbst verlieren.
 */
export async function loadRecipes() {
  try {
    const res = await api.get('/recipes');
    state.recipes = res.data ?? [];
    state.loadError = null;
  } catch (err) {
    console.error('[Recipes] loadRecipes Fehler:', err);
    state.recipes = [];
    state.loadError = err;
  }
}

export async function loadCategories() {
  try {
    const res = await api.get('/shopping/categories');
    state.categories = res.data;
  } catch {
    state.categories = [];
  }
}

// Ist das Einkaufsmodul deaktiviert oder gibt es keine Liste, bleibt state.lists
// leer und die Karte zeigt die Übernahme-Aktion gar nicht erst an.
export async function loadShoppingLists() {
  if (isModuleDisabled('shopping')) {
    state.lists = [];
    return;
  }
  try {
    const res = await api.get('/shopping');
    state.lists = res.data ?? [];
  } catch {
    state.lists = [];
  }
}

// Household-wide names marked as usually at home (#3792): the mark belongs to
// the name, not the recipe, so it is loaded once for the page, the same way
// public/pages/shopping/dialogs/usual-ingredients.ts reads it for its own
// management list.
export async function loadUsualIngredients() {
  if (isModuleDisabled('shopping')) {
    state.usualIngredients = new Map();
    return;
  }
  try {
    const res = await api.get('/shopping/usual-ingredients');
    state.usualIngredients = new Map((res.data ?? []).map(
      (row: { id: number; ingredient_key: string; name: string }) => [row.ingredient_key, { id: row.id, name: row.name }],
    ));
  } catch {
    state.usualIngredients = new Map();
  }
}

// „Diese Woche geplant": die Rezepteliste kannte ihren eigenen Wochenplan
// nicht - die Verbindung der beiden Kuechen-Raeume war nur im Meals-Tab
// sichtbar, und die Liste las sich als kontextlose CRUD-Ablage (Critique
// 2026-08-27, P2). Die Zuordnung steht laengst in meals.recipe_id; der Server
// liefert ohne week-Parameter die aktuelle Woche. Ein Fehler laesst die
// Angabe schlicht weg - die Liste haengt nicht an ihr.
export async function loadPlannedRecipes() {
  if (isModuleDisabled('meals')) {
    state.plannedRecipeIds = new Set();
    return;
  }
  try {
    const res = await api.get('/meals');
    state.plannedRecipeIds = new Set((res.data ?? []).map((m: { recipe_id?: number | null }) => m.recipe_id).filter(Boolean));
  } catch {
    state.plannedRecipeIds = new Set();
  }
}
