/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { t } from '/i18n.js';
import { ingredientMatchKey } from '/shared/ingredient-match-key.js';
import { pantryAccess, mayMatchIngredient } from '../access.ts';
import type { Recipe, RecipeIngredient } from '../types.ts';

/**
 * Der Zuordnungs-Zustand einer Zutat als Element.
 *
 * Bei `read` bleibt der ZUSTAND stehen und nur die HANDLUNG geht (die Regel aus
 * #467): ein Mitglied, das den Vorrat nur ansehen darf, sieht die Zuordnung,
 * kann sie aber nicht aendern. Bei `none` steht hier gar nichts - wer den
 * Vorrat nicht sehen darf, erfaehrt auch nicht, dass es dort eine Zeile gibt.
 *
 * NUR DIE BESTEHENDE ZUORDNUNG STEHT AN DER ZEILE (Re-Critique 2026-09-27, W2).
 * Hier stand an jeder offenen Zutat „Nicht zugeordnet" - sechsmal je Rezept,
 * unterstrichen, lauter als die Menge. Die Zuordnung ist ein Werkzeug fuer den
 * Vorrat, kein Zustand des Rezepts; ihr Fehlen ist der Normalfall und braucht
 * kein Wort je Zeile. Der Weg dorthin steht EINMAL unter der Liste
 * (`pantryMatchBulkEl`). Das Wort „fehlt" bleibt weiter ausgeschlossen (Kopf
 * dieses Abschnitts): wo nichts steht, behauptet die Zeile auch nichts.
 */
export function pantryMatchEl(recipe: Recipe, ing: RecipeIngredient) {
  const access = pantryAccess();
  if (access === 'none') return document.createDocumentFragment();

  const matched = Boolean(ing.pantry_product_id);
  if (!matched) return document.createDocumentFragment();
  const text = ing.pantry_product_name as string | null;

  if (!mayMatchIngredient(recipe.id)) {
    const span = document.createElement('span');
    span.className = 'recipe-detail__ingredient-match';
    span.textContent = text;
    return span;
  }

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'recipe-detail__ingredient-match';
  btn.dataset.action = 'match-ingredient';
  btn.dataset.id = String(recipe.id);
  btn.dataset.ingredient = ing.name;
  btn.textContent = text;
  // Der sichtbare Text ist der Zustand, nicht die Handlung - deshalb sagt das
  // Zugaengliche-Name-Feld, was der Knopf TUT, und nennt die Zutat dazu: in
  // einer Liste aus acht Zutaten waere „Zuordnen" achtmal derselbe Name.
  btn.setAttribute('aria-label', t('recipes.ingredientMatchAction', { name: ing.name }));
  return btn;
}

/**
 * DER EINE WEG ZU DEN OFFENEN ZUORDNUNGEN: ein stiller Knopf unter der Liste,
 * der sagt, wie viele Zutaten noch keine Vorratszeile haben, und sie in EINEM
 * Dialog zuordnen laesst. Nur fuer Konten, die den Vorrat schreiben duerfen -
 * Nur-Lesende sehen die bestehenden Zuordnungen und keine Handlung (#467).
 * `null`, wenn es nichts zu tun gibt.
 */
/**
 * Die offenen Zutaten eines Rezepts, je Schreibweise EINE (#1448, Teil 4): die
 * Zuordnung gilt fuer die Schreibweise, zwei gleich geschriebene Zutaten waeren
 * zwei Auswahlfelder fuer dieselbe Frage, und das zuletzt gespeicherte gewaenne
 * still. Die erste in der Liste steht fuer sie.
 * @param {{ ingredients?: any[] }} recipe
 */
export function openMatchIngredients(recipe: Recipe) {
  const seen = new Set();
  return (recipe.ingredients ?? []).filter((ing) => {
    if (ing.pantry_product_id) return false;
    const key = ingredientMatchKey(ing.name);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function pantryMatchBulkEl(recipe: Recipe) {
  if (!mayMatchIngredient(recipe.id)) return null;
  const open = openMatchIngredients(recipe);
  if (!open.length) return null;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn btn--ghost recipe-detail__match-open';
  btn.dataset.action = 'match-ingredients';
  btn.dataset.id = String(recipe.id);
  btn.insertAdjacentHTML('beforeend', '<i data-lucide="link" class="icon-md" aria-hidden="true"></i>');
  const label = document.createElement('span');
  label.textContent = t('recipes.ingredientMatchOpen', { count: open.length });
  btn.appendChild(label);
  return btn;
}
