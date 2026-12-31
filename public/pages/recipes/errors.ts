/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { computeRecipeCookability } from '/shared/recipe-cookability.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { showToast } from '/utils/toast-show.ts';
import { errorSentence, isGone } from '/utils/friendly-error.ts';
import { ingredientMatchKey } from '/shared/ingredient-match-key.ts';
import { state, recipesMod } from './state.ts';
import { renderSourceFilter } from './views/source-filter.ts';
import { renderRecipeList } from './views/list.ts';
import type { DialogHandle } from '/components/modal/index.ts';
import type { Recipe } from './types.ts';

/**
 * EIN WEG FUER DIE FEHLER-TOASTS DER SEITE (#1909). Der Toast sagt den Satz der
 * App (`errorSentence`): den Fall, den der Server mit `reason` nennt, sonst den
 * allgemeinen Satz der Stelle - nie den Text des Servers.
 *
 * Sagt der Grund, dass es das Ziel der Handlung nicht mehr gibt (`isGone`: ein
 * anderes Haushaltsmitglied hat das Rezept oder die Einkaufsliste geloescht,
 * der Abgleich mit einer Rezeptquelle hat das Rezept entfernt oder seine
 * Zutaten ersetzt), nimmt die Seite genau dieses Ding aus ihrem Stand
 * (`dropGone`) und zeichnet neu. KEIN NACHLADEN der ganzen Liste: eine
 * verspaetete Antwort ersetzte sonst, was der Nutzer inzwischen getan hat,
 * und die Objekte, die ein offener Dialog haelt (Zuschnitt nach Codex an
 * #2001). Die Aufrufstelle nennt, worum es ging (`recipeId`, `ingredientName`,
 * `listId`). `dialog` ist der Griff des Dialogs, aus dem die Handlung kam (die
 * Rueckgabe von `openModal()`): geschlossen wird nur, wenn genau
 * dieser Dialog noch offen ist - einen inzwischen geoeffneten anderen laesst
 * die Antwort stehen (Codex an #1994).
 *
 * `owner` ist der Container der Seite, VOR der Anfrage gemerkt. Erst nach der
 * Antwort gelesen, waere es nach "Seite verlassen und zurueck" der NEUE
 * Container - und eine spaete Antwort nahme etwas aus dem frisch geladenen
 * Stand, das der Nutzer dort inzwischen wieder angelegt hat (Codex an #2001).
 * Zeigt die Seite nicht mehr diesen Container, bleibt es beim Satz: kein
 * Entfernen, kein Zeichnen.
 *
 * @param {unknown} err
 * @param {{ owner?: object|null, fallbackKey?: string, dialog?: DialogHandle|null, recipeId?: number|null,
 *   recipeRef?: object|null, ingredientName?: string|null, listId?: number|null }} [options]
 */
export async function reportError(err: unknown, {
  owner = null, fallbackKey = 'common.errorGeneric', dialog = null, recipeId = null, recipeRef = null,
  ingredientName = null, listId = null,
}: {
  owner?: HTMLElement | null;
  fallbackKey?: string;
  dialog?: DialogHandle | null;
  recipeId?: number | null;
  recipeRef?: Recipe | null;
  ingredientName?: string | null;
  listId?: number | null;
} = {}) {
  showToast(errorSentence(err, fallbackKey), 'danger');
  if (!isGone(err)) return;
  if (dialog?.isOpen()) await dialog.close({ force: true });
  // Wer die Seite inzwischen verlassen hat (oder neu betreten), bekommt weder
  // seinen Stand angefasst noch etwas gezeichnet.
  if (!stillShown(owner)) return;
  if (!dropGone((err as { data: { reason: string } }).data.reason, { recipeId, recipeRef, ingredientName, listId })) return;
  // War das das letzte Rezept der gewaehlten Quelle, gibt es die Quelle im
  // Filter nicht mehr: sonst stuende eine leere Liste unter einem leeren Label.
  if (state.sourceFilter !== 'all' && !state.recipes.some((r) => r.source === state.sourceFilter)) {
    state.sourceFilter = 'all';
  }
  renderSourceFilter();
  renderRecipeList({ repaint: true });
  // Der Ausloeser ist mit der Liste neu gebaut: den Fokus auf seinen
  // Nachfolger tragen.
  refocusAfterRender();
}

/**
 * Nimmt aus dem Stand der Seite, was der Server als "gibt es nicht mehr"
 * gemeldet hat. Nur per ID bzw. Name, und `filter` statt Neuaufbau: die
 * uebrigen Rezept- und Zutatenobjekte bleiben dieselben, ein offener
 * Zuordnungsdialog schreibt also weiter in den aktuellen Stand.
 *
 * - Rezept weg (`recipes_recipe_not_found`, beim Einplanen
 *   `meals_selected_recipe_not_found`): das Rezept faellt aus der Liste.
 * - Zutat weg (`recipes_ingredient_not_found`): jede Zutat mit demselben
 *   Schluessel faellt aus dem Rezept - der Server sucht mit
 *   `ingredientMatchKey()` (getrimmt, Leerraum gefaltet, klein), "gibt es
 *   nicht mehr" gilt also fuer "Salz" und "salz" zugleich. Hat der Abgleich die Zutaten ERSETZT, kennt die Seite die neuen
 *   nicht - die zeigt erst das naechste Laden der Seite.
 * - Einkaufsliste weg (`shopping_list_not_found`): die Liste faellt aus der
 *   Auswahl.
 *
 * @returns {boolean} ob sich der Stand geaendert hat
 */
function dropGone(reason: string, { recipeId, recipeRef, ingredientName, listId }: {
  recipeId?: number | null;
  recipeRef?: Recipe | null;
  ingredientName?: string | null;
  listId?: number | null;
}) {
  if (reason === 'recipes_recipe_not_found' || reason === 'meals_selected_recipe_not_found') {
    if (recipeId == null) return false;
    const before = state.recipes.length;
    state.recipes = state.recipes.filter((r) => r.id !== recipeId);
    return state.recipes.length !== before;
  }
  if (reason === 'recipes_ingredient_not_found') {
    // NUR an dem Rezept-Objekt, an dem die Anfrage hing (`recipeRef`, vor
    // der Anfrage gemerkt). Hat der Nutzer das Rezept inzwischen gespeichert,
    // steht dort ein neues Objekt mit dem Stand des Servers - eine spaete
    // Antwort nimmt ihm keine Zutat, die das Speichern wieder angelegt hat
    // (Codex an #2001). Rezepte und Listen brauchen das nicht: eine ID, die
    // es einmal nicht mehr gab, kommt nicht zurueck.
    const recipe = state.recipes.find((r) => r.id === recipeId);
    if (!recipe || recipe !== recipeRef || ingredientName == null) return false;
    const before = (recipe.ingredients ?? []).length;
    const key = ingredientMatchKey(ingredientName);
    recipe.ingredients = (recipe.ingredients ?? []).filter((i) => ingredientMatchKey(i.name) !== key);
    if (recipe.cookability) recipe.cookability = computeRecipeCookability(recipe.ingredients);
    return recipe.ingredients.length !== before;
  }
  if (reason === 'shopping_list_not_found') {
    if (listId == null) return false;
    const before = state.lists.length;
    state.lists = state.lists.filter((l) => l.id !== listId);
    return state.lists.length !== before;
  }
  return false;
}

/**
 * Zeigt die Seite noch diesen Container? Die Navigation in ein anderes Modul
 * leert `_container` nicht, die Variable zeigt dann weiter auf den
 * abgehaengten Container. "Derselbe Container" allein haelt deshalb nicht: er muss
 * auch noch im DOM haengen (Codex an #2001). Sonst zeichnete ein spaetes
 * Nachladen in eine Seite, die niemand mehr sieht, und zoege den Fokus auf
 * der neuen Seite weg.
 */
export function stillShown(owner: HTMLElement | null) {
  return Boolean(owner) && recipesMod._container === owner && owner!.isConnected === true;
}

export const isSelectedPantryItemGone = (err: unknown) => isGone(err) && (err as { data: { reason?: string } }).data.reason === 'recipes_selected_pantry_item_not_found';
