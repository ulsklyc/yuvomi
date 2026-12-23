/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { filteredRecipes } from '../data.ts';
import { state, recipesMod } from '../state.ts';
import { renderSourceFilter } from './source-filter.ts';
import { renderRecipeList } from './list.ts';

/**
 * Waehlt in der Spalte ein Rezept aus, das die Seite gerade selbst angelegt
 * hat (Neu, Duplizieren).
 *
 * Ein benanntes Ziel schlaegt einen alten Filter (#936, dort fuer den
 * Deep-Link). Die Kopie eines Mealie-Rezepts ist nativ und faellt aus dem
 * Quellenfilter "Mealie"; ein neues Rezept passt nicht zwingend zur Suche.
 * Unbedingt ausgewaehlt stand rechts ein Rezept ohne Zeile links (Codex an
 * #1477). Also fallen Suche und Filter weg, BEVOR ausgewaehlt wird - und nur
 * dann, wenn das Rezept sonst fehlte: wer unter "Suppe" eine Suppe anlegt,
 * behaelt seine Suche.
 */
export function selectOwnRecipe(id: string | number) {
  if (!recipesMod._md?.isSplit()) return;
  if (!filteredRecipes().some((r) => String(r.id) === String(id))) {
    state.query = '';
    state.sourceFilter = 'all';
    state.cookableOnly = false;
    recipesMod._search?.clear();
    renderSourceFilter();
    renderRecipeList();
  }
  recipesMod._md.select(id);
}
