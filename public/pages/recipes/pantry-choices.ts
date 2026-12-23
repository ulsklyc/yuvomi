/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { api } from '/api.js';
import { html } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import { t, getNumberFormat } from '/i18n.js';
import { ingredientMatchKey } from '/shared/ingredient-match-key.ts';
import { computeRecipeCookability } from '/shared/recipe-cookability.ts';
import { pantryQuantityLabel } from '/shared/pantry-units.ts';
import { locationLabel } from '/utils/pantry-locations.ts';
import { state } from './state.ts';
import type { IngredientMatchAnswer, PantryChoice, Recipe, RecipeIngredient } from './types.ts';

/**
 * Die Produkte des Haushalts aus der Antwort von GET /pantry, fuer die Auswahl
 * (#1448, Teil 4): je Produkt Name, Einheit, Summe und die Orte seiner Chargen.
 * Ein Produkt ohne Charge steht mit 0 darin - es ueberlebt seine letzte
 * Packung, und eine Zuordnung darauf bleibt richtig.
 */
export function pantryChoices(body: {
  data?: Array<{ product_id?: number | null; location_id?: number | null; location_name?: string | null }>;
  products?: Array<{ id: number; name: string; unit: string; total_quantity?: number }>;
}): PantryChoice[] {
  const places = new Map<number, Map<string, string | null>>();
  for (const batch of body?.data ?? []) {
    if (batch.product_id == null) continue;
    if (!places.has(batch.product_id)) places.set(batch.product_id, new Map());
    places.get(batch.product_id)?.set(String(batch.location_id ?? 'none'), batch.location_name ?? null);
  }
  return (body?.products ?? []).map((product) => ({
    id: product.id,
    name: product.name,
    unit: product.unit,
    total: Number(product.total_quantity) || 0,
    places: [...(places.get(product.id)?.values() ?? [])],
  }));
}

/**
 * Ein Produkt im Auswahlfeld, wie die Produktzeile im Vorrat es sagt:
 * "Milch · 2 l insgesamt · 2 Orte", mit einem Ort "Milch · 1 l · Kühlschrank",
 * ohne Charge "Zahnpasta · 0 Stück".
 */
function pantryOptionLabel(product: PantryChoice) {
  const quantity = pantryQuantityLabel(product.total, product.unit, {
    t, formatNumber: (/** @type {number} */ n) => getNumberFormat({ maximumFractionDigits: 2 }).format(n),
  });
  const teile = [product.name];
  if (product.places.length > 1) {
    teile.push(t('pantry.productTotal', { quantity }), t('pantry.productPlaces', { count: product.places.length }));
  } else {
    teile.push(quantity);
    if (product.places.length === 1) {
      const place = product.places[0];
      teile.push(place ? locationLabel(place) : t('pantry.unlocated'));
    }
  }
  return teile.join(' · ');
}

/**
 * Die Optionen EINER Vorrats-Auswahl: "nicht zugeordnet" und je Produkt sein
 * Name samt Menge und Ort. Ein Helfer fuer jede Auswahl - Einzel- und
 * Sammeldialog und den Neuaufbau nach "das gewaehlte Produkt gibt es nicht
 * mehr", damit sie nicht auseinanderlaufen.
 */
export function pantrySelectOptions(products: PantryChoice[], selectedId: number | null = null) {
  return html`<option value="">${t('recipes.ingredientMatchNone')}</option>${products.map((product) => html`<option value="${product.id}"
    ?selected=${product.id === selectedId}>${pantryOptionLabel(product)}</option>`)}`;
}

/**
 * Die Antwort einer Zuordnung in den geladenen Stand tragen: an JEDE Zutat
 * jedes Rezepts mit derselben Schreibweise (#1448, Teil 4) - die Zuordnung
 * gilt fuer den Haushalt, und die Seite soll das zeigen, ohne die Liste neu
 * zu laden. `own` ist die Zutat des Dialogs, falls der Stand sie inzwischen
 * durch ein frisches Objekt ersetzt hat. Gibt die betroffenen Rezepte zurueck.
 */
export function applyHouseholdMatch(data: IngredientMatchAnswer, own: RecipeIngredient | null | undefined): Recipe[] {
  const key = data.ingredient_key ?? ingredientMatchKey(own?.name ?? '');
  const fields = {
    pantry_product_id: data.pantry_product_id ?? null,
    pantry_product_name: data.pantry_product_name ?? null,
    pantry_item_id: data.pantry_item_id ?? null,
    pantry_item_name: data.pantry_item_name ?? null,
    pantry_stock_status: data.pantry_stock_status ?? null,
  };
  if (own) Object.assign(own, fields);
  const touched: Recipe[] = [];
  for (const recipe of state.recipes) {
    let hit = false;
    for (const ing of recipe.ingredients ?? []) {
      if (ingredientMatchKey(ing.name) !== key) continue;
      Object.assign(ing, fields);
      hit = true;
    }
    if (hit) {
      // `null` heisst: ohne Vorrats-Leserecht geladen.
      if (recipe.cookability) recipe.cookability = computeRecipeCookability(recipe.ingredients ?? []);
      touched.push(recipe);
    }
  }
  return touched;
}

/**
 * Die im Dialog GEWAEHLTE Vorratszeile ist weg (#1909): der Dialog bleibt mit
 * seiner Auswahl offen, jede Auswahl bekommt den aktuellen Vorrat. Eine Wahl,
 * die es noch gibt, bleibt stehen; eine weggefallene steht danach auf "nicht
 * zugeordnet", und die erste davon traegt den Fokus. Scheitert das Nachladen,
 * bleibt die Auswahl, wie sie war - der Satz steht schon da.
 */
export async function offerCurrentPantryItems(selects: HTMLSelectElement[]) {
  let items: PantryChoice[];
  try {
    items = pantryChoices(await api.get('/pantry'));
  } catch (err) {
    console.warn('[Recipes] pantry reload failed:', err);
    return;
  }
  const present = new Set(items.map((item) => String(item.id)));
  let focusTarget: HTMLSelectElement | null = null;
  for (const select of selects) {
    const chosen = String(select.value ?? '');
    // Die Auswahl gehoert lit allein (draw ersetzt alle Optionen).
    draw(select, pantrySelectOptions(items));
    const keep = chosen !== '' && present.has(chosen);
    select.value = keep ? chosen : '';
    if (!keep && chosen !== '' && !focusTarget) focusTarget = select;
  }
  focusTarget?.focus();
}
