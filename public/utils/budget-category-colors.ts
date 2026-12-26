/**
 * Module: Budget-Kategoriefarben
 * Purpose: EINE Farbe je Ausgabenkategorie in jeder Budget-Ansicht.
 *
 * DIE KATEGORIE BEHAELT IHRE FARBE (Critique 2026-10-16, D9). „Wohnen" stand
 * in der Uebersicht im Modulton, im Plan in Amber (dem Zustand „knapp") und in
 * der Statistik in ihrer Serienfarbe - dieselbe Kategorie in drei Farben. Die
 * Farbe ist jetzt die Identitaet der Kategorie und kommt fuer Uebersicht, Plan
 * und Statistik aus dieser einen Zuordnung. Ein Zustand (knapp, ueber Plan)
 * spricht ueber Text und Icon, nicht durch Umfaerben.
 *
 * DIE FARBE FOLGT DER KATEGORIE, NICHT DEM RANG (R19, Critique 2026-10-16).
 * Bis dahin vergab die Zuordnung die Serienfarben nach Ausgabenhoehe im
 * gezeigten Zeitraum - "Wohnen" war im Oktober Serie 1 und im November, als
 * der Urlaub teurer war, Serie 2. Jetzt hat jede Kategorie eine BEVORZUGTE
 * Farbe aus ihrer Stelle im Katalog des Haushalts (Reihenfolge der
 * Kategorienliste, also stabil ueber Monate und Ansichten). Nur wenn zwei im
 * selben Zeitraum gezeigte Kategorien dieselbe bevorzugte Farbe haetten (mehr
 * Kategorien als Farben), weicht die kleinere auf die naechste freie aus - so
 * teilen sich im Donut weiterhin nie zwei Segmente eine Farbe. Sind alle
 * Farben vergeben, traegt der Rest die neutrale Farbe der Sammelscheibe.
 */

// Eigene Datenreihen-Palette (tokens.css) statt geborgter Fremdmodul-Akzente.
export const CATEGORY_SERIES_COLORS = Object.freeze([
  'var(--chart-series-1)', 'var(--chart-series-2)', 'var(--chart-series-3)',
  'var(--chart-series-4)', 'var(--chart-series-5)', 'var(--chart-series-6)',
  'var(--chart-series-7)',
]);

type CategoryExpense = { category: string; expenses: number };

/** Farbe der Sammelscheibe ("Sonstige") und jeder Kategorie jenseits der Palette. */
export const CATEGORY_OTHER_COLOR = 'var(--color-text-tertiary)';

/**
 * Kategorie -> Index in CATEGORY_SERIES_COLORS (-1 = Sammelfarbe).
 * @param byCategory  der gezeigte Zeitraum
 * @param catalog  Schluessel der Ausgabenkategorien in Katalog-Reihenfolge
 */
export function categoryColorIndex(byCategory: CategoryExpense[] | null | undefined, catalog: string[] | null | undefined = []): Map<string, number> {
  const size = CATEGORY_SERIES_COLORS.length;
  const position = new Map<string, number>((catalog ?? []).map((key, i): [string, number] => [key, i]));
  const shown = (byCategory ?? [])
    .filter((c) => c.expenses < 0)
    .sort((a, b) => Math.abs(b.expenses) - Math.abs(a.expenses));
  // Was der Katalog nicht kennt (die Maske fremder Buchungen, eine geloeschte
  // Kategorie), reiht sich hinter dem Katalog ein - in der Reihenfolge ihres
  // Schluessels, also ebenfalls stabil.
  const strangers = [...new Set(shown.map((c) => c.category).filter((key) => !position.has(key)))].sort();
  strangers.forEach((key, i) => position.set(key, (catalog?.length ?? 0) + i));
  const taken: Set<number> = new Set();
  const out: Map<string, number> = new Map();
  for (const c of shown) {
    const preferred = position.get(c.category)! % size;
    let index = -1;
    for (let step = 0; step < size; step += 1) {
      const candidate = (preferred + step) % size;
      if (!taken.has(candidate)) { index = candidate; break; }
    }
    if (index >= 0) taken.add(index);
    out.set(c.category, index);
  }
  return out;
}

/**
 * Die Farbe einer Kategorie als CSS-Wert, oder `null` ohne Ausgaben im
 * Zeitraum (dann hat sie keinen Balken, der eine Farbe braucht).
 * @param index - aus categoryColorIndex(); null ohne Zuordnung (nur der Katalog zaehlt)
 * @param category
 */
export function categoryColor(index: Map<string, number> | null | undefined, category: string): string | null {
  const i = index?.get(category);
  if (i == null) return null;
  return i < 0 ? CATEGORY_OTHER_COLOR : CATEGORY_SERIES_COLORS[i];
}

/**
 * ZWEITE KODIERUNG BEI TRITANOPIE (R20, Entscheidung Ulas 2026-10-18).
 * Simuliert (Machado 2009, Schwere 1,0) trennen sich Petrol/Gruen (Serie 2/7)
 * nur mit dE 5,6 und Orange/Magenta (Serie 3/6) mit 6,2 - unter der Schwelle
 * 8, ab der Farbe allein traegt. Neue Farben gibt es nicht (die Serien sind
 * zugleich die Kontofarben); je Paar traegt eine Serie eine Schraffur, in
 * jedem Diagramm, das die Kategoriefarbe zeigt: Donut-Segment, Kategorie- und
 * Unterkategorie-Balken, Planbalken. So bleibt die Zuordnung Ring -> Balken
 * auch ohne Farbsehen eindeutig. Die beiden schraffierten (Magenta, Gruen)
 * liegen auch bei Tritanopie weit auseinander. `test:budget-ui` rechnet nach.
 */
export const TEXTURED_SERIES = Object.freeze([5, 6]);

/**
 * Die Textur einer Kategorie (`'hatch'`) oder `null` - aus derselben Zuordnung
 * wie categoryColor(), damit Farbe und Muster nie auseinanderlaufen.
 * @param index - aus categoryColorIndex(); null ohne Zuordnung (nur der Katalog zaehlt)
 * @param category
 */
export function categoryTexture(index: Map<string, number> | null | undefined, category: string): 'hatch' | null {
  const i = index?.get(category);
  return i != null && TEXTURED_SERIES.indexOf(i) >= 0 ? 'hatch' : null;
}

/**
 * DER JOURNAL-PUNKT TRAEGT DIE FARBE DER KATEGORIE (R22, D9). Bis dahin sagte
 * er das Vorzeichen (gruen Einnahme, grau Ausgabe) - eine zweite Kodierung neben
 * dem Betrag, waehrend dieselbe Kategorie in Balken, Ring und Plan ihre Farbe
 * trug. Farbe und Textur kommen aus derselben Zuordnung wie im Diagramm; eine
 * Kategorie, die im gezeigten Zeitraum keine Ausgabe hat (ein Suchtreffer aus
 * einem anderen Monat), nimmt die bevorzugte Farbe ihrer Katalogstelle. Was der
 * Katalog nicht kennt, bleibt ohne Farbe (`null`, der Punkt steht neutral).
 * @param index - aus categoryColorIndex(); null ohne Zuordnung (nur der Katalog zaehlt)
 * @param category
 * @param catalog  Schluessel der Ausgabenkategorien in Katalog-Reihenfolge
 */
export function categoryPaint(index: Map<string, number> | null | undefined, category: string, catalog: string[] | null | undefined = []): { color: string | null; texture: 'hatch' | null } {
  const color = categoryColor(index, category);
  if (color != null) return { color, texture: categoryTexture(index, category) };
  const position = (catalog ?? []).indexOf(category);
  if (position < 0) return { color: null, texture: null };
  const i = position % CATEGORY_SERIES_COLORS.length;
  return { color: CATEGORY_SERIES_COLORS[i], texture: TEXTURED_SERIES.indexOf(i) >= 0 ? 'hatch' : null };
}
