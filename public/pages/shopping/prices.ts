/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { formatMoney, currencyFractionDigits } from '/utils/money.js';
import { state } from './state.ts';
import type { ShoppingPriceItem } from './types.ts';

/**
 * Artikel bearbeiten.
 *
 * WAS HIER FALSCH WAR (Critique 2026-07-30, P2): dieser Dialog und das
 * strukturgleiche Vorrats-Modal sind dieselbe Handlung - „diesen Eintrag ändern" -
 * und waren zwei verschiedene Dinge. Der Vorrat: Titel „Artikel bearbeiten", acht
 * Felder, Löschen / Abbrechen / Speichern. Der Einkauf: der DATENWERT als Titel
 * („Cherry tomatoes"), zwei Felder (Link, Notiz), Schließen und Speichern - KEIN
 * Abbrechen, und Name und Menge waren gar nicht änderbar. Wer einen Tippfehler im
 * Artikelnamen hatte, musste die Zeile löschen und neu anlegen.
 *
 * Jetzt: derselbe Titel aus demselben Key, Name / Menge / Kategorie editierbar,
 * Abbrechen neben Speichern. Die Rich-Felder (Link, Notiz) bleiben, wo sie waren -
 * sie sind der Grund, aus dem der Dialog existiert, und der Quick-Add bleibt
 * bewusst schlank.
 *
 * KEIN LÖSCHEN im Dialog, anders als im Vorrat: die Einkaufszeile trägt es selbst
 * (× auf Zeigergeräten, Wischen auf Touch), und beide Wege haben Undo. Ein dritter
 * Weg an einer Stelle, an der man gerade einen Namen tippt, wäre eine
 * Fehlerquelle, kein Gewinn.
 */
/** Der Preis als Betrag in der Haushaltswaehrung, in deren kleinster Einheit gespeichert. */
export function priceReadText(cents: number | string | null | undefined) {
  if (cents == null) return '';
  return formatMoney(Number(cents) / 10 ** currencyFractionDigits(state.currency), state.currency);
}

/**
 * @typedef {object} ShoppingPriceItem
 * @property {number|string|null} [price_cents]
 * @property {number|string|null} [estimated_price_cents]
 * @property {string|null} [quantity]
 */

/**
 * Liefert den maßgeblichen Zeilenpreis eines Artikels in Cents (#1003):
 * der tatsächliche Preis oder der Schätzpreis aus vorherigen Käufen, wie er ist.
 * 0 ist ein bekannter Preis (Gratis-Artikel, #3295); nur `null` heisst "kein Preis".
 * @param {ShoppingPriceItem} item
 */
export function itemPriceCents(item: ShoppingPriceItem) {
  const price = item.price_cents ?? item.estimated_price_cents;
  if (price == null || price === '') return null;
  const cents = Number(price);
  return Number.isFinite(cents) && cents >= 0 ? cents : null;
}
