/**
 * Modul: Provider-Label gegen die Einkaufskategorien des Haushalts (#3790)
 * Zweck: Ein Zutaten-Label vom Provider, das eine Kategorie des Haushalts beim
 *        Namen nennt, gilt vor der Keyword-Liste (categorize.js). Gelesen wird
 *        nur; aus einem Label entsteht nie eine Kategorie.
 * Dependencies: ../../utils/i18n.js, public/shared/shopping-category-keys.ts
 */
import { createHash } from 'node:crypto';
import { resolveHouseholdLocale, translate } from '../../utils/i18n.js';
import { DEFAULT_CATEGORY_I18N } from '../../../public/shared/shopping-category-keys.ts';

/**
 * Der Stand der Kategorien, wie er jetzt ist. `match` liefert den gespeicherten
 * Namen oder null: zuerst genau dieser Name, dann ohne Gross- und
 * Kleinschreibung, dann der Name, unter dem der Haushalt eine eingebaute
 * Kategorie liest. `fingerprint` aendert sich, sobald `match` anders antworten
 * kann (Namen, Sprache), nicht beim Umsortieren.
 *
 * @param {ReturnType<typeof import('../../db.js').get>} database
 */
export function householdCategories(database) {
  const locale = resolveHouseholdLocale(database);
  const names = /** @type {{ name: string }[]} */ (
    database.prepare('SELECT name FROM shopping_categories ORDER BY sort_order, id').all()
  ).map((row) => row.name);
  // Erst hoch, dann tief: so ist auch 'STRASSE' die 'Straße', und in der Sprache
  // des Haushalts, weil Tuerkisch zwei verschiedene I kennt.
  const fold = (/** @type {string} */ text) => text.trim().normalize('NFC').toLocaleUpperCase(locale).toLocaleLowerCase(locale);

  return {
    fingerprint: createHash('sha256').update(JSON.stringify([locale, [...names].sort()])).digest('hex').slice(0, 12),
    /** @param {string|undefined} label */
    match(label) {
      const wanted = label?.trim();
      if (!wanted) return null;
      const folded = fold(wanted);
      return names.find((name) => name === wanted)
        ?? names.find((name) => fold(name) === folded)
        ?? names.find((name) => Object.hasOwn(DEFAULT_CATEGORY_I18N, name)
          && fold(translate(locale, DEFAULT_CATEGORY_I18N[name])) === folded)
        ?? null;
    },
  };
}
