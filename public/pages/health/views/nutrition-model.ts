/**
 * The nutrition state and its default visibility.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { defaultVisibility } from '../access.ts';
import type { NutritionState } from '../types.ts';

// ========================================================
// NÄHRWERTE-TAB
// ========================================================

// Naehrwerte-View-Zustand. ENTGEGENGENOMMEN, NICHT GERECHNET (#1326,
// docs/DECISIONS.md Abschnitt 8): `summary` kommt fertig vom Server, weil das
// Dashboard dieselbe Zahl braucht - eine zweite Rechnung hier waere eine
// zweite Wahrheit, und die Kachel wuerde dem Tab widersprechen.
export const nutrition: NutritionState = {
  meId: null,
  personId: null,
  members: [],
  entries: [],
  summary: null,
  loaded: false,
  error: false,
  root: null,
};

/**
 * Die Standard-Sichtbarkeit dieses Bereichs IN SEINER SCHREIBWEISE.
 *
 * `defaultVisibility()` antwortet im Paar private/family - so speichert
 * `health_visibility_defaults` die Wahl der Person, und so steht sie auch in
 * den Einstellungen. Diese Tabelle fuehrt dagegen den kanonischen Satz
 * (private/all, docs/DECISIONS.md Abschnitt 5). Uebersetzt wird hier, damit der
 * Dialog nicht anfaengt, ein zweites Vokabular zu kennen.
 */
export function defaultNutritionVisibility() {
  return defaultVisibility('nutrition') === 'family' ? 'all' : 'private';
}
