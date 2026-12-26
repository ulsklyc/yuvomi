/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { t } from '/i18n.js';
import { mayTransferPantryToShopping } from '/utils/kitchen-transfer.ts';
import { setBulkPill, clearBulkPill } from '/utils/bulk-pill.ts';
import { state } from '../state.ts';
import { lowProducts } from '../products.ts';
import { sendToShopping } from '../to-shopping.ts';
import { shoppingEntry } from './product.ts';

/**
 * Sammelaktion des „Fast leer"-Filters, seit Etappe 5 als Pille in der unteren
 * Shell-Zone (utils/bulk-pill.ts) statt als Block über der Liste. Sie lag davor
 * schon zweimal falsch: zuerst als letztes Element der Chip-Leiste (hinter dem
 * horizontalen Scroll, faktisch unsichtbar), dann als eigene Zeile darüber, die
 * dem Einkauf gemessene 103px Listenfläche kostete.
 *
 * DAS LABEL IST DIE ZAHL, NICHT DIE ERKLÄRUNG. Es stand hier „Diese Artikel
 * sind aufgebraucht oder unter dem Mindestbestand." - ein Satz, den der aktive
 * Filterchip („Fast leer") daneben schon sagt, und der auf einer einzeiligen
 * Fläche nichts als eine Ellipse hinterlässt. Was die Pille beitragen muss,
 * ist der Umfang von „Alles": worauf der Knopf wirkt. Dieselbe Antwort gibt der
 * Einkauf mit „3 Artikel abgehakt".
 *
 * UND BEI 320px IST GENAU DIESER UMFANG WEG (Etappe 7, 2026-08-13). Dort fällt
 * das Subjekt weg - gemessen verlangt „10 Artikel fast leer" 116,2px, frei
 * bleiben neben der Kapsel 86,9 von 264px Innenbreite. Übrig steht dann „Alles
 * auf die Einkaufsliste" allein auf einer dunklen Fläche: ein Quantor ohne
 * Bezugswort, lesbar als „der ganze Vorrat" statt als die zehn Artikel des
 * aktiven Filters.
 *
 * DIE GEFAHR IST EINE ANDERE ALS IM EINKAUF, DIE LÜCKE DIESELBE. Dort trägt die
 * Löschen-Kapsel die Marke, weil ein fehlendes Objekt vor einer nicht
 * rückfragenden Löschung teuer ist; hier ist die Aktion harmlos und trotzdem
 * mehrdeutig - „In den Vorrat" wäre es nicht, „Alles" ist es. Gemessen misst
 * die Kapsel mit Marke rund 194 von 264px, die Pille bleibt einzeilig.
 *
 * Die Zahl ist dieselbe, die das Subjekt nennt: `visibleItems()` ist der
 * gefilterte UND gesuchte Satz, und `sendToShopping` bekommt genau ihn.
 */
export function renderBulkBar(): void {
  const products = state.filter === 'low' ? lowProducts() : [];
  // Die Pille traegt genau EINE Aktion, und die schreibt in den EINKAUF
  // (#1265): ohne Schreibrecht dort endete sie im 403 - also keine Pille.
  if (!products.length || !mayTransferPantryToShopping()) {
    clearBulkPill();
    return;
  }
  // One entry per PRODUCT with the product's shortfall (#1448, step 3): milk
  // in two places goes over once, as "3 l", not twice.
  setBulkPill({
    label: t('pantry.bulkPillLabel', { count: products.length }),
    actions: [{
      label: t('pantry.toShoppingAll'),
      count: products.length,
      onClick: (btn: HTMLButtonElement) => {
        const now = lowProducts();
        sendToShopping(now, btn, now.map(shoppingEntry));
      },
    }],
  });
}
