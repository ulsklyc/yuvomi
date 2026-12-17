/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { api } from '/api.js';
import { t, getNumberFormat } from '/i18n.js';
import { esc } from '/utils/html.js';
import { ingredientMatchKey } from '/shared/ingredient-match-key.js';
import { pantryQuantityLabel } from '/shared/pantry-units.js';
import { locationLabel } from '/utils/pantry-locations.js';
import { state } from './state.ts';

/**
 * Die Produkte des Haushalts aus der Antwort von GET /pantry, fuer die Auswahl
 * (#1448, Teil 4): je Produkt Name, Einheit, Summe und die Orte seiner Chargen.
 * Ein Produkt ohne Charge steht mit 0 darin - es ueberlebt seine letzte
 * Packung, und eine Zuordnung darauf bleibt richtig.
 * @param {{ data?: Array<{ product_id?: number|null, location_id?: number|null, location_name?: string|null }>, products?: Array<{ id: number, name: string, unit: string, total_quantity?: number }> }} body
 * @returns {Array<{ id: number, name: string, unit: string, total: number, places: Array<string|null> }>}
 */
export function pantryChoices(body) {
  /** @type {Map<number, Map<string, string|null>>} */
  const places = new Map();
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
 * @param {{ name: string, unit: string, total: number, places: Array<string|null> }} product
 */
function pantryOptionLabel(product) {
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
 * @param {Array<{ id: number, name: string, unit: string, total: number, places: Array<string|null> }>} products
 * @param {number|null} [selectedId]
 */
export function pantrySelectOptionsHtml(products, selectedId = null) {
  return `<option value="">${esc(t('recipes.ingredientMatchNone'))}</option>${products.map((product) => `<option value="${esc(String(product.id))}"${
    product.id === selectedId ? ' selected' : ''
  }>${esc(pantryOptionLabel(product))}</option>`).join('')}`;
}

/**
 * Die Antwort einer Zuordnung in den geladenen Stand tragen: an JEDE Zutat
 * jedes Rezepts mit derselben Schreibweise (#1448, Teil 4) - die Zuordnung
 * gilt fuer den Haushalt, und die Seite soll das zeigen, ohne die Liste neu
 * zu laden. `own` ist die Zutat des Dialogs, falls der Stand sie inzwischen
 * durch ein frisches Objekt ersetzt hat. Gibt die betroffenen Rezepte zurueck.
 * @param {{ ingredient_key?: string, pantry_product_id: number|null, pantry_product_name: string|null, pantry_item_id?: number|null, pantry_item_name?: string|null }} data
 * @param {any} own
 */
export function applyHouseholdMatch(data, own) {
  const key = data.ingredient_key ?? ingredientMatchKey(own?.name ?? '');
  const fields = {
    pantry_product_id: data.pantry_product_id ?? null,
    pantry_product_name: data.pantry_product_name ?? null,
    pantry_item_id: data.pantry_item_id ?? null,
    pantry_item_name: data.pantry_item_name ?? null,
  };
  if (own) Object.assign(own, fields);
  /** @type {any[]} */
  const touched = [];
  for (const recipe of /** @type {any[]} */ (state.recipes)) {
    let hit = false;
    for (const ing of recipe.ingredients ?? []) {
      if (ingredientMatchKey(ing.name) !== key) continue;
      Object.assign(ing, fields);
      hit = true;
    }
    if (hit) touched.push(recipe);
  }
  return touched;
}

/**
 * Die im Dialog GEWAEHLTE Vorratszeile ist weg (#1909): der Dialog bleibt mit
 * seiner Auswahl offen, jede Auswahl bekommt den aktuellen Vorrat. Eine Wahl,
 * die es noch gibt, bleibt stehen; eine weggefallene steht danach auf "nicht
 * zugeordnet", und die erste davon traegt den Fokus. Scheitert das Nachladen,
 * bleibt die Auswahl, wie sie war - der Satz steht schon da.
 *
 * @param {HTMLSelectElement[]} selects
 */
export async function offerCurrentPantryItems(selects) {
  let items;
  try {
    items = pantryChoices(await api.get('/pantry'));
  } catch (err) {
    console.warn('[Recipes] pantry reload failed:', err);
    return;
  }
  const present = new Set(items.map((item) => String(item.id)));
  let focusTarget = null;
  for (const select of selects) {
    const chosen = String(select.value ?? '');
    select.replaceChildren();
    select.insertAdjacentHTML('beforeend', pantrySelectOptionsHtml(items));
    const keep = chosen !== '' && present.has(chosen);
    select.value = keep ? chosen : '';
    if (!keep && chosen !== '' && !focusTarget) focusTarget = select;
  }
  focusTarget?.focus();
}
