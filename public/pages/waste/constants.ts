/**
 * The fixed vocabulary of the waste page: the upcoming window, weekday and ordinal keys, the type presets and the colour palette.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { USER_COLORS } from '/utils/color.js';

/** A type preset: name key, icon and colour of a waste type created with one tap. */
export interface TypePreset { key: string; icon: string; color: string }

export const UPCOMING_WINDOW_DAYS = 90;

export const WEEKDAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

export const WEEKDAY_LABEL_KEYS: Record<string, string> = {
  MO: 'waste.weekdayMon', TU: 'waste.weekdayTue', WE: 'waste.weekdayWed', TH: 'waste.weekdayThu',
  FR: 'waste.weekdayFri', SA: 'waste.weekdaySat', SU: 'waste.weekdaySun',
};

// -1 (last) or 1-4 (nth) - the same bound server/services/waste-domain.js's
// own ORDINAL_WEEKDAY_VALUES accepts (#1063 Phase 9).
export const ORDINAL_WEEKDAY_VALUES = [1, 2, 3, 4, -1];

export const ORDINAL_LABEL_KEYS: Record<string, string> = {
  1: 'waste.ordinalFirst', 2: 'waste.ordinalSecond', 3: 'waste.ordinalThird',
  4: 'waste.ordinalFourth', '-1': 'waste.ordinalLast',
};

// Sunday=0..Saturday=6, matching server/services/recurrence.js's own DAY_MAP -
// needed here only to pre-fill a valid anchor_date, never to compute an
// actual occurrence (the server remains the one place recurrence math lives).
export const DAY_INDEX: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

// Die Vorlagen ziehen ihre Farbe aus der geteilten Startpalette
// (utils/color.js, Re-Critique 2026-09-28): Sperrmuell trug vorher #7C3AED -
// im Dark exakt die Flaeche des Primaerknopfs -, Restmuell und Wertstoff
// lagen auf der gehobenen Dark-Karte unter 3:1. Bestehende Abfallarten
// behalten ihre Farbe; das Raster zeigt sie dann als „Aktuelle Farbe".
export const TYPE_PRESETS: TypePreset[] = [
  { key: 'general', icon: 'trash-2', color: '#78808C' },
  { key: 'recycling', icon: 'recycle', color: '#3B82F6' },
  { key: 'organic', icon: 'leaf', color: '#16A34A' },
  { key: 'paper', icon: 'newspaper', color: '#D97706' },
  { key: 'glass', icon: 'wine', color: '#059669' },
  { key: 'bulky', icon: 'armchair', color: '#D946EF' },
];

/**
 * DIE KURATIERTE PALETTE ERSETZT DEN FREIEN FARBWAEHLER (Audit UX,
 * 2026-09-12). Der Dialog bot vorher ein nacktes `<input type="color">` an -
 * also 16,7 Millionen Farben ohne jede Untergrenze. Wer dort Weiss, Hellgelb
 * oder Schwarz waehlte, bekam ein Abfallart-Symbol, das auf der Karte
 * praktisch verschwand (hell auf hellem Grund) bzw. im dunklen Thema
 * unsichtbar wurde - und nichts im Dialog hielt ihn davon ab.
 *
 * Dieselbe Antwort, die Notizen, Kalender, Budget und der
 * Kategorie-Verwalter auf dieselbe Frage schon geben: eine kleine feste
 * Auswahl statt eines Regenbogens. Seit der Re-Critique 2026-09-28 ist es die
 * geteilte Startpalette `USER_COLORS` (utils/color.js): jede Farbe dort haelt
 * >= 3:1 auf `--color-surface` und `--color-surface-raised` in BEIDEN Themes
 * - der fruehere Kommentar versprach das, #7C3AED (2.57) und #2563EB (2.84)
 * hielten es auf dem dunklen Kartengrund nicht.
 *
 * Jede Preset-Farbe steht im Raster: nur so kann die Preset-Auswahl im
 * Dialog ihre Farbe als aktiven Swatch zeigen, statt einen Wert zu setzen,
 * den das Raster gar nicht kennt.
 *
 * KEIN `getReadableTextColor()`. Diese Farbe wird nirgends als TEXTfarbe auf
 * einem freien Grund gesetzt - waste.js faerbt damit ausschliesslich das
 * `aria-hidden` SVG-Symbol der Zeile (Typkarte und Abholzeile). Sie ist damit
 * eine Schmuckfarbe im Sinne der User-Farben-Regel, kein Schriftzug, und
 * braucht keine gerechnete Tinte - wohl aber die Untergrenze, die diese
 * Palette ist.
 */
export const WASTE_TYPE_COLORS = USER_COLORS;
