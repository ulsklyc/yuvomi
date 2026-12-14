/**
 * Part of the birthdays page; the entry and the order of the parts: birthdays/index.ts.
 */

import { openBirthdaySheet } from './views/detail.ts';
import type { Birthday, MasterDetail } from './types.ts';

/**
 * `?open=<id>` UNTER der Spaltenschwelle (#1821): die Geburtstagszeile der
 * Uebersicht und der Treffer der Suche nennen EINEN Anlass, also geht sein
 * Leseblatt auf. In der Spalte hat der Baustein ihn schon ausgewaehlt, und
 * dort bleibt der Parameter stehen - die Auswahl IST die Adresse.
 *
 * Unter der Schwelle verlaesst er die Adresse, BEVOR das Blatt aufgeht, und
 * ohne eigenen History-Eintrag: dieselbe Regel wie bei den Notizen. Das Blatt
 * ist ein Dialog; bliebe der Parameter, schluege es bei jedem Neuladen und bei
 * jedem Zurueck auf diese Seite wieder auf. Die Reihenfolge zaehlt: das Blatt
 * legt seinen Zurueck-Schritt auf die Adresse, die dann gilt.
 *
 * @returns {boolean} true, wenn ein Blatt aufging
 */
export function openBirthdayFromQueryNarrow(md: MasterDetail | null, find: (id: string) => Birthday | undefined, { loc = window.location, openSheet = openBirthdaySheet } = {}) {
  if (!md || md.isSplit()) return false;
  const id = new URLSearchParams(loc.search ?? '').get('open');
  if (id === null) return false;
  md.clear({ history: 'replace' });
  const birthday = find(id);
  if (!birthday) return false;
  openSheet(birthday);
  return true;
}
