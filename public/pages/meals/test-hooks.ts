/**
 * The internals the tests reach (__test).
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { mealPayloadFromRecipe } from '/utils/recipe-to-meal.ts';
import { scaleQuantityText } from '/utils/scale-quantity.ts';
import { state, mealsState } from './state.ts';
import { getWeekStartOf } from './common.ts';
import { READ_SAFE_ACTIONS } from './access.ts';
import { loadMembers, loadPreferences, loadWeek } from './data.ts';
import { mealCook, mealCookMark } from './cook.ts';
import { buildRandomMealAssignments, mealTitleSuggestions, railRecipeTarget } from './plan-model.ts';
import { formatWeekLabel, onNarrowWeekLabelQueryChange, startWeek, syncTodayButton, weekNavHtml } from './views/week-nav.ts';
import { addRecipeToSlot, deleteMeal, moveMeal, transferMeal } from './meal-actions.ts';
import { wireDragDrop } from './drag.ts';
import { cookPicker, showCookForScope } from './dialogs/meal-cook.ts';
import { mealFormMarkup } from './dialogs/meal-form.ts';
import { saveModal } from './dialogs/meal-save.ts';
import { mealRead } from './dialogs/meal-read.ts';
import { openMealLogEatenModal } from './dialogs/meal-log-eaten.ts';
import { openMealModal } from './dialogs/meal.ts';
import { openRandomizeModal, runRandomize } from './dialogs/randomize.ts';
import { renderSlot } from './views/meal-slot.ts';
import { emptyWeekOptions, onGridClick, renderWeekGrid, revealToday, wireGrid } from './views/week-grid.ts';
import { planRecipeFromRail, renderRecipeSidebar, wireRailToggle, wireRecipeSidebar } from './views/recipe-rail.ts';
import { mealsLayoutMarkup, mealsToolsMenuMarkup } from './views/frame.ts';

/**
 * Loosely typed on purpose: the suites hand in hand-built stand-ins for panels, events and
 * rows, which the parts' own types (stage B) do not describe. Before the typing every
 * parameter here was an implicit `any`, so this keeps the tests where they were. The pure
 * plan helper keeps its type: the suites read its result.
 */
export const __test: Record<string, any> & { buildRandomMealAssignments: typeof buildRandomMealAssignments } = {
  buildRandomMealAssignments,
  // Verschieben per Ziehen (R16): optimistisch, mit Ruecksprung und Meldung.
  moveMeal,
  // Kuechenkopf (Kopfregel mobil): das EINE Werkzeugmenue (test-meals.js).
  mealsToolsMenuMarkup,
  mealPayloadFromRecipe,
  // Skalierte Zutatenmenge: haengt an der Format-Locale und ist deshalb nur
  // verhaltensgetrieben pruefbar (siehe test-meals.js).
  scaleQuantityText,
  // Zeitraum-Kopf (#1164): Reihenfolge und Sichtbarkeitsregel des
  // „Heute"-Resets sind verhaltensgetrieben gepinnt (test-meals.js).
  weekNavHtml,
  syncTodayButton,
  getWeekStartOf,
  formatWeekLabel,
  state,
  // PR #1200 Review Runde 3, Nice-to-have 1: der bisherige Verdrahtungstest
  // las `renderWeekGrid()` als QUELLTEXT (Regex auf den Funktionskoerper) -
  // ein auskommentiertes `// syncTodayButton();` im echten Render-Pfad blieb
  // gruen, solange der String noch irgendwo im Funktionskoerper stand. Dieser
  // Wrapper laesst den TATSAECHLICHEN Render-Pfad laufen (mit einem
  // uebergebenen Test-Container statt des Modul-internen `_container`), damit
  // der Test die echte Verdrahtung prueft, nicht ihre Textform.
  renderWeekGridForTest(container: HTMLElement) {
    mealsState._container = container;
    renderWeekGrid();
  },
  // PR #1200 Review Runde 3, Nice-to-have 4: pinnt, dass ein Wechsel ueber die
  // 640px-Schwelle das Wochen-Label wirklich neu zeichnet (test-meals.js).
  onNarrowWeekLabelQueryChange,
  // #1317: Griff-Markup und der ECHTE pointerdown-Handler, verhaltensgetrieben
  // gepinnt (test-meals.js, „Ziehgriff").
  renderSlot,
  wireDragDrop,
  // A4 P1 (Critique 2026-09-26): die Reihenfolge Rezept-Spalte -> „heute in den
  // Blick" wird als Programm gefahren (test-meals.js, „Montag").
  revealToday,
  wireRailToggle,
  setContainerForTest(container: HTMLElement) { mealsState._container = container; mealsState._railSettled = false; },
  // #1290: der Transfer in den Einkauf braucht BEIDE Schreibrechte - Markup
  // (Kachel und Dialog) und der Handler werden als Programm gefahren
  // (test-kitchen-transfer-ui.js).
  mealFormMarkup,
  openMealModal,
  transferMeal,
  // Re-Kritik 2026-09-28 (A4 P1-1): Rezept einplanen ohne Ziehen - Ziel der
  // Spalte, Spalte samt Klick, Vorschlaege des Namensfelds
  // (test-meals-recipe-entry.js).
  railRecipeTarget,
  // #1265: Nur-lesen im Essensplan - Leseansicht, Positivliste, Verdrahtung
  // und jeder Schreibweg als Programm (test-kitchen-readonly-ui.js).
  READ_SAFE_ACTIONS,
  mealsLayoutMarkup,
  emptyWeekOptions,
  mealRead,
  openMealLogEatenModal,
  wireGrid,
  onGridClick,
  planRecipeFromRail,
  addRecipeToSlot,
  openRandomizeModal,
  runRandomize,
  saveModal,
  deleteMeal,
  renderRecipeSidebar,
  wireRecipeSidebar,
  mealTitleSuggestions,
  // #1679: der Koch einer Mahlzeit - Zeichen an der Karte, Auswahl im Dialog,
  // Wert in der Leseansicht und der Absende-Pfad (test-meals-cook.js).
  mealCook,
  mealCookMark,
  cookPicker,
  loadMembers,
  showCookForScope,
  // #2075: loadPreferences() und loadWeek() werden exportiert, damit der Test
  // die echte Ladereihenfolge (Präferenz zuerst, dann Wochenberechnung) als
  // Programm fahren kann.
  loadPreferences,
  loadWeek,
  startWeek,
};
