/**
 * Loading the week, the lists, the categories, the recipes, the members and the preferences.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { api } from '/api.js';
import { setWeekStart } from '/i18n.js';
import { weekStartIndex } from '/shared/date.ts';
import { primeMealTypeNames } from '/utils/meal-types.ts';
import { state } from './state.ts';
import { getWeekStartOf } from './common.ts';

// --------------------------------------------------------
// API-Wrapper
// --------------------------------------------------------

/** The latest call of loadWeek(): only its answer may be written. */
let weekTurn = 0;
let weekLoad: Promise<void> = Promise.resolve();

/** An older call resolves with the latest one, so that its caller draws the week now shown. */
export function loadWeek(week: string): Promise<void> {
  const currentWeek = getWeekStartOf(week);
  state.currentWeek = currentWeek;
  const turn = ++weekTurn;
  weekLoad = (async () => {
    try {
      const res = await api.get(`/meals?week=${currentWeek}`);
      if (turn !== weekTurn) return weekLoad;
      state.meals     = Array.isArray(res.data) ? res.data : [];
      state.loadError = null;
    } catch (err) {
      if (turn !== weekTurn) return weekLoad;
      console.error('[Meals] loadWeek Fehler:', err);
      state.meals     = [];
      // Der Fehler wird bis zum Renderer getragen statt in einen Toast gelegt.
      // Ein Toast verschwindet nach Sekunden, der falsche Leerzustand darunter
      // blieb stehen - von den beiden Meldungen überlebte also genau die
      // irreführende (Critique P0, 2026-07-30).
      state.loadError = err;
    }
  })();
  return weekLoad;
}

export async function loadLists() {
  try {
    const res   = await api.get('/shopping');
    state.lists = res.data;
  } catch {
    state.lists = [];
  }
}

export async function loadCategories() {
  try {
    const res       = await api.get('/shopping/categories');
    state.categories = res.data;
  } catch {
    state.categories = [];
  }
}

export async function loadRecipes() {
  try {
    const res = await api.get('/recipes');
    state.recipes = res.data;
  } catch {
    state.recipes = [];
  }
}

/**
 * Wer als Koch waehlbar ist (#1679): die Haushaltsmitglieder, wie
 * `/family/members` sie durch das eine Mitglieder-Praedikat liefert - ohne
 * Hauspersonal, Gaeste und Wandtabletts (docs/DECISIONS.md, Eintrag 4). Die
 * Route lehnt genau die ab, die hier fehlen.
 *
 * AUCH BEI `read`. Eine Wahl gibt es dort nicht, die Liste traegt aber das
 * BILD des Kochs: die Mahlzeit nennt nur id, Name und Farbe (mealCook()), das
 * Profilbild steht einmal je Person hier statt an jeder Mahlzeit der Woche.
 * `/family/members` ist kein Modul der Rechteverwaltung und fuer jede Sitzung
 * lesbar; scheitert der Abruf, bleiben die Initialen.
 */
export async function loadMembers() {
  try {
    const res = await api.get('/family/members');
    state.members = Array.isArray(res.data) ? res.data : [];
  } catch (err) {
    // NICHT STILL: der Fehler geht in die Konsole wie der von loadWeek(), und
    // eine schon geladene Liste bleibt stehen - Mitglieder aendern sich
    // seltener, als ein Abruf scheitert. Scheitert schon der ERSTE Abruf, ist
    // die Liste weiter leer; dann holt der Dialog sie beim Oeffnen nach
    // (openMealModal() -> refreshCookPicker()).
    console.error('[Meals] loadMembers Fehler:', err);
  }
}

export async function loadPreferences() {
  try {
    const res = await api.get('/preferences');
    state.visibleMealTypes = res.data.visible_meal_types ?? state.visibleMealTypes;
    state.weekStart = weekStartIndex(res.data.week_start);
    // Der frische Wert auch fuer den Datepicker, der ihn aus i18n.js liest (#2533).
    if (res.data.week_start) setWeekStart(res.data.week_start);
    primeMealTypeNames(res.data);
  } catch {
    // Default beibehalten
  }
}
