/**
 * Module state of the meals page that more than one part reads or writes, and the
 * hooks through which a lower part reloads or draws an area of a higher one.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import type { MealsHooks, MealsPageState, MealsPageVars } from './types.ts';

// --------------------------------------------------------
// State
// --------------------------------------------------------

export const state: MealsPageState = {
  currentWeek:      null,   // YYYY-MM-DD (erster Tag der Haushaltswoche)
  weekStart:        1,      // JS-getDay()-Wert des Haushaltswochenstarts (1 = Mo)
  meals:            [],
  recipes:          [],
  lists:            [],     // Einkaufslisten für Transfer-Dropdown
  categories:       [],     // Einkaufskategorien für Zutaten
  members:          [],     // Haushaltsmitglieder für die Koch-Auswahl (#1679)
  modal:            null,
  visibleMealTypes: ['breakfast', 'lunch', 'dinner', 'snack'],
  /** Gefangener Fehler des letzten Wochen-Ladevorgangs, sonst null.
   *  Ohne dieses Feld ist eine fehlgeschlagene Woche von einer leeren Woche
   *  nicht zu unterscheiden - und der Renderer zeigte den Leerzustand. */
  loadError:        null,
};

/** The module lets of the page, as fields: a part that reassigns one writes it here. */
export const mealsState: MealsPageVars = {
  // Container-Referenz für Hilfsfunktionen (wird in render() gesetzt)
  _container: null,
  _userId: null,
  _userName: null,

  /**
   * Steht die Rezept-Spalte schon (ein- oder ausgeklappt)? Erst dann darf das
   * Board entscheiden, ob „heute" verdeckt ist - siehe revealToday().
   */
  _railSettled: false,

  _dragRecipeId: null,

  _suppressNextClick: false,
};

/** Functions of a higher part that a lower part calls; index.ts installs them. */
export const mealsHooks: MealsHooks = {
  renderWeekGrid: null,
  renderRecipeSidebar: null,
  openMealModal: null,
};
