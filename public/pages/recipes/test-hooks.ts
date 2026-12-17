/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { state, recipesMod } from './state.ts';
import { shoppingTransferButton, fillRecipeDetail, renderIngredientSections } from './views/detail.ts';
import { transferRecipe } from './transfer.ts';
import { recipeModalFooterHtml, openRecipeModal, saveRecipe } from './dialogs/recipe-form.ts';
import { rowShowsThumb, fabEl, emptyListOptions, buildRecipeList } from './views/list.ts';
import { READ_SAFE_ACTIONS } from './access.ts';
import { onSplitClick, SPLIT_ACTIONS } from './actions.ts';
import { renderRecipePane } from './views/master-detail.ts';
import { planRecipe } from './dialogs/plan.ts';
import { removeRecipe, duplicateRecipe } from './recipe-actions.ts';
import { openPantryMatchModal, openPantryBulkMatchModal } from './dialogs/pantry-match.ts';
import { pantryMatchEl, pantryMatchBulkEl } from './views/pantry-match.ts';
import { pantryChoices, pantrySelectOptionsHtml, applyHouseholdMatch } from './pantry-choices.ts';
import { takeRecipeFromPantry } from './take.ts';

const testDoor = {
  // #1290: der Transfer in den Einkauf braucht BEIDE Schreibrechte - Knopf und
  // Handler werden als Programm gefahren (test-kitchen-transfer-ui.js).
  state,
  shoppingTransferButton,
  transferRecipe,
  // R8 H10: Loeschen links im Dialogfuss.
  recipeModalFooterHtml,
  // R16: eigene Rezepte zeigen ihr Bild in Liste und Detail.
  rowShowsThumb, fillRecipeDetail,
  // #1265: Nur-lesen in den Rezepten - Zeile, Detail, Positivliste und jeder
  // Schreibweg als Programm (test-kitchen-readonly-ui.js).
  READ_SAFE_ACTIONS,
  SPLIT_ACTIONS,
  fabEl,
  emptyListOptions,
  buildRecipeList,
  setContainerForTest(container: HTMLElement | null) { recipesMod._container = container; },
  renderRecipePane,
  onSplitClick,
  openRecipeModal,
  saveRecipe,
  planRecipe,
  removeRecipe,
  duplicateRecipe,
  openPantryMatchModal,
  openPantryBulkMatchModal,
  pantryMatchEl,
  pantryMatchBulkEl,
  // #1448 Teil 4: die Auswahl listet Produkte, und eine Zuordnung gilt fuer jede
  // Zutat derselben Schreibweise (test-kitchen-readonly-ui.js).
  pantryChoices,
  pantrySelectOptionsHtml,
  applyHouseholdMatch,
  // #3288: aus dem Vorrat nehmen, mit einem Idempotency-Key je Versuch
  // (test-recipe-take-from-pantry-ui.js).
  takeRecipeFromPantry,
  renderIngredientSections,
};

/**
 * The test door, loosened like the budget, shopping and schedule doors: the suites call the
 * functions with plain objects and read back what they return, so the parameters stay open (any);
 * the return values and the constants keep their types.
 */
type LooseDoor<T> = {
  [K in keyof T]: T[K] extends (...args: any[]) => infer R ? (...args: any[]) => R : T[K];
};

export const __test: LooseDoor<typeof testDoor> = testDoor;
