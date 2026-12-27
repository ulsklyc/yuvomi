/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { t } from '/i18n.js';
import { toDecimalString, breaksOffAtSeparator } from '/utils/money.ts';
import { PANTRY_UNITS } from '/shared/pantry-units.ts';
import { ingredientMatchKey } from '/shared/ingredient-match-key.ts';
import type { ShoppingItem } from './types.ts';

/**
 * Die Einheiten des Vorrats, wie man sie in eine Einkaufsmenge schreibt.
 *
 * Bis R23 las die Zerlegung nur g/kg/ml/l, „2 Dosen" und „1 Packung" landeten
 * bei „Stück" - und die Uebernahme legte damit eine zweite Zeile neben die
 * Dosen im Regal (Critique R23, G3: shopping.js ~3080). Gelesen werden jetzt die
 * metrischen Symbole, die Namen der Einheiten in der eingestellten Sprache in
 * allen Pluralformen (dieselben Keys, die der Vorrat anzeigt - so passt die
 * Liste zu jeder der 27 Sprachen, ohne einen zweiten Wortschatz zu pflegen) und
 * die englischen Kurzformen, die Etiketten und Rezepte sprachuebergreifend
 * benutzen. Kein Raten darueber hinaus: ein unbekanntes Wort bleibt „Stück",
 * und der Dialog zeigt die Einheit in einem Feld, das sich korrigieren laesst.
 */
const UNIT_SHORTHANDS = Object.freeze({
  pcs: ['pc', 'pcs', 'piece', 'pieces'],
  pkg: ['pkg', 'pack', 'packs', 'pck', 'pkt'],
  can: ['can', 'cans', 'tin', 'tins'],
  bottle: ['bottle', 'bottles', 'btl'],
  jar: ['jar', 'jars'],
  bag: ['bag', 'bags'],
  tube: ['tube', 'tubes'],
  roll: ['roll', 'rolls'],
  box: ['box', 'boxes'],
  portion: ['portion', 'portions'],
});

export function pantryUnitWords(units: readonly string[]) {
  const words = new Map<string, string>();
  const add = (word: string, unit: string) => {
    const key = String(word ?? '').trim().toLocaleLowerCase().replace(/\.$/, '');
    if (key && !words.has(key)) words.set(key, unit);
  };
  for (const unit of units) {
    add(unit, unit);
    const base = `pantry.units.${unit}`;
    for (const count of [undefined, 0, 1, 2, 3, 5, 11, 21, 0.5]) {
      const label = t(base, count === undefined ? undefined : { count });
      if (label !== base) add(label, unit);
    }
    for (const word of (UNIT_SHORTHANDS as Record<string, readonly string[]>)[unit] ?? []) add(word, unit);
  }
  return words;
}

/**
 * Zerlegt den Freitext einer Einkaufsmenge in Zahl + Vorrats-Einheit.
 *
 * Zahl und Einheit sind getrennt gelesen: die Zahl sprachunabhaengig ueber die
 * Region (unten), die Einheit ueber `pantryUnitWords()` oben. Alles andere
 * landet bei „Stück" und lässt sich im Dialog in einem Griff ändern.
 *
 * @param {string} raw
 * @param {Map<string,string>} [unitWords]  Wort -> Einheit; Standard: die Einheiten in der aktuellen Sprache
 */
export function parseShoppingQuantity(raw: string | null | undefined, unitWords = pantryUnitWords(PANTRY_UNITS)) {
  const fallback = { quantity: 1, unit: 'pcs' };
  const text = String(raw ?? '').trim();
  if (!text) return fallback;

  // Dieselbe Umschrift wie die Betragsfelder (utils/money.ts): sie leitet Ziffern
  // und Dezimaltrenner aus der eingestellten Region ab. Ein eigenes
  // `replace(',', '.')` stand hier und war in beide Richtungen falsch - unter
  // en-US gruppiert das Komma Tausender, aus „1,000 g" wurde die Menge 1, und
  // unter ar oder fa kam eine Eingabe in östlichen Ziffern gar nicht erst an
  // (`\d` ist ASCII). Beides ohne Fehlermeldung: die Zeile im Übernahme-Dialog
  // stand einfach auf 1.
  //
  // `freeText`, weil hier nur der ANFANG gelesen wird: eine Gruppierung weiter
  // hinten geht diese Zerlegung nichts an. Ohne das fiel „6 × 1.000 ml" auf die
  // Menge 1 zurueck, obwohl die 6 eindeutig ist.
  //
  // Eine gruppierte Zahl weist die Umschrift ab und liefert einen leeren String.
  // Dann bleibt es beim Standard, statt zwischen 1 und 1000 zu raten - dieselbe
  // Entscheidung wie beim Preis, hier aber mit dem sanfteren Ausgang: der Dialog
  // zeigt die Menge in einem Feld, das sich korrigieren lässt.
  const decimal = toDecimalString(text, { freeText: true });
  if (!decimal) return fallback;

  // Der Trenner ist hier immer der Punkt - die Umschrift oben hat den der Region
  // bereits übersetzt.
  const match = decimal.match(/^(\d+(?:\.\d+)?)/);
  if (!match) return fallback;

  // Bricht die Zahl mitten in einem Trennzeichen ab, ist sie nicht gelesen,
  // sondern abgeschnitten. Die Umschrift weist zwar eine erkannte Gruppierung
  // ab, aber nicht jede: „٢٬٥٠" hat nur zwei Stellen hinter dem Trenner, ist
  // also kein Gruppierungsmuster - und ein Trenner, den die Region nicht kennt,
  // steht ohnehin einfach da (unter fa trennt das ASCII-Komma nichts). Diese
  // Regex liest nur den ANFANG und nähme daraus wortlos die 2.
  //
  // Über die geteilte Prüfung aus utils/money.ts, die genau die Trennzeichen der
  // wählbaren Regionen kennt: „irgendein Zeichen zwischen zwei Ziffern" war zu
  // breit und traf „2x500 g" mit, also die Multiplikator-Schreibweise, die
  // ausdrücklich lesbar bleiben soll.
  const rest = decimal.slice(match[1].length);
  if (breaksOffAtSeparator(rest)) return fallback;

  const quantity = Number(match[1]);
  if (!Number.isFinite(quantity) || quantity <= 0) return fallback;

  // Das Wort direkt hinter der Zahl, mit oder ohne Leerzeichen („500g",
  // „2 Dosen"). Nur Buchstaben und ein Abkuerzungspunkt: „2 x 500 g" liest das
  // „x", kennt es nicht und bleibt bei Stück - die 2 ist die Menge.
  const word = rest.match(/^\s*([\p{L}]+\.?)/u)?.[1] ?? '';
  const unit = word ? unitWords.get(word.toLocaleLowerCase().replace(/\.$/, '')) : null;
  return { quantity, unit: unit ?? 'pcs' };
}

/**
 * Wo und in welcher Einheit ein eingekaufter Artikel im Vorrat landet (R23, D3).
 *
 * Bis R23 galt EIN Lagerort fuer den ganzen Einkauf, und die Einheit kam allein
 * aus dem Freitext: die Milch ging in den Vorratsschrank, und „Milch" ohne Menge
 * stand als „1 Stück" neben dem Liter im Kuehlschrank (Critique R23, G3 P1: 6
 * Dubletten aus 10 Artikeln). Jetzt je Zeile vorbelegt, in dieser Reihenfolge:
 *
 *  1. Es gibt den Artikel schon (gleicher Name, normalisiert wie das Produkt):
 *     sein Lagerort, und seine Einheit, wenn die Menge selbst keine nennt.
 *  2. Sonst die Kategorie: der Ort, an dem der Haushalt die meisten Artikel
 *     dieser Einkaufskategorie lagert - gelernt aus dem eigenen Bestand, keine
 *     Tabelle, die in 27 Sprachen und jedem Haushalt anders stimmen muesste.
 *  3. Sonst die Kopfauswahl „Alle nach …" (der erste Ort).
 *
 * @returns {{ quantity: number, unit: string, locationId: string, source: 'stock'|'category'|'default' }}
 */
export function pantryTransferPreset(item: ShoppingItem, pantry: { items: any[] }, unitWords: Map<string, string>, fallbackLocationId: number | string | null) {
  const parsed = parseShoppingQuantity(item.quantity, unitWords);
  const key = ingredientMatchKey(item.name);
  const stock = pantry.items.filter((p: any) => key && ingredientMatchKey(p.name) === key);
  if (stock.length) {
    const same = stock.find((p: any) => p.unit === parsed.unit) ?? stock[0];
    return {
      quantity: parsed.quantity,
      unit: parsed.unit === 'pcs' ? same.unit : parsed.unit,
      locationId: same.location_id == null ? '' : String(same.location_id),
      source: 'stock',
    };
  }
  const counts = new Map();
  for (const p of pantry.items) {
    if (p.category !== item.category || p.location_id == null) continue;
    counts.set(p.location_id, (counts.get(p.location_id) ?? 0) + 1);
  }
  const [best] = [...counts.entries()].sort((x, y) => y[1] - x[1]);
  if (best) return { quantity: parsed.quantity, unit: parsed.unit, locationId: String(best[0]), source: 'category' };
  return { quantity: parsed.quantity, unit: parsed.unit, locationId: fallbackLocationId, source: 'default' };
}
