/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { resolveShoppingTarget, announceTransfer, transferMessage, mayTransferPantryToShopping } from '/utils/kitchen-transfer.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { normalizePantryQuantity, pantryQuantityLabel } from '/shared/pantry-units.ts';
import { formatQuantity } from './format.ts';
import { ensureLists } from './data.ts';
import type { PantryItem, PantryProductEntry, PantryProductItem, PantryShortfallItem, PantryTransferEntry } from './types.ts';

// --------------------------------------------------------
// Einkaufsliste
// --------------------------------------------------------

/**
 * Fehlmenge als Anzeigetext: bis zum Mindestbestand auffüllen. Ohne
 * Mindestbestand bleibt die Menge offen - im Laden entscheidet man selbst.
 * Takes a batch, or a product's total as `{ quantity, min_quantity, unit }`.
 */
export function shortfallText(item: PantryShortfallItem): string | null {
  if (item.min_quantity == null) return null;
  const missing = normalizePantryQuantity(Number(item.min_quantity) - Number(item.quantity), { fallback: 0 });
  if (missing <= 0) return null;
  // Derselbe Helfer wie die Zeile: auch auf dem Einkaufszettel „2 Dosen".
  return pantryQuantityLabel(missing, item.unit as string, { t, formatNumber: formatQuantity });
}

/**
 * `entries` overrides what goes over: a product is handed over by its product
 * id (`pantry_product_id`) with its shortfall (shoppingEntry).
 */
export async function sendToShopping(items: Array<PantryItem | PantryProductEntry | PantryProductItem>, btn: HTMLButtonElement | null, entries: PantryTransferEntry[] | null = null): Promise<void> {
  if (!items.length) return;
  // Zweite Linie hinter Warenkorb und Pille - auch fuer einen Knoten, den ein
  // Rechtewechsel ueberholt hat.
  if (!mayTransferPantryToShopping()) return;

  let lists;
  try {
    lists = await ensureLists();
  } catch (err) {
    showToast(errorSentence(err), 'danger');
    return;
  }

  // Vorprüfung, Listenwahl und die Antwort auf „es gibt keine Liste" liegen im
  // geteilten Baustein (utils/kitchen-transfer.ts) - dieselbe Abfolge stand
  // vorher in allen drei erzeugenden Tabs, mit drei Ergebnissen.
  const target = await resolveShoppingTarget(lists);
  if (!target) return;

  // Während des Transfers gesperrt, wie im Rezepte-Tab. Ohne das lässt sich der
  // Warenkorb mehrfach antippen, und jeder Klick erzeugt einen eigenen Toast mit
  // eigenem Undo - von denen nur der letzte etwas zurücknimmt.
  if (btn) btn.disabled = true;
  try {
    const res = await api.post(`/shopping/${target.id}/import-pantry`, {
      items: entries ?? items.map((item) => ({ pantry_item_id: item.id, quantity: shortfallText(item as PantryItem) })),
    });
    const { added = 0, skipped = 0, added_ids: addedIds = [] } = res.data ?? {};
    if (!added) {
      showToast(t('pantry.toShoppingNone'), 'info');
      return;
    }
    // Zwei vollständige Sätze, mit Leerzeichen verbunden. Vorher stand ein
    // Interpunkt dazwischen: das ergab einen zusammengesetzten Satz, der in
    // Sprachen mit anderer Satzstellung bricht, und ein Screenreader liest das
    // Zeichen mit (Critique 2026-07-29). Ein einziger Key mit beiden Zahlen
    // wäre die Alternative - der müsste dann aber zwei Plurale in einem String
    // beugen, was Intl.PluralRules nicht kann.
    // `list` nennt das ZIEL. „… auf die Einkaufsliste übernommen." benannte den
    // Typ, nicht die Liste - bei mehreren Listen bleibt damit offen, auf welche
    // (Critique 2026-07-30, P1). Der Name steht hier ohnehin fest: entweder gibt es
    // nur eine Liste, oder der Nutzer hat sie gerade ausgewählt.
    const message = transferMessage('pantry.toShoppingDone', { added, skipped, list: target.name });

    // Meldung, Standzeit, Tab-Zahl und Rücknahme kommen aus dem geteilten
    // Baustein. Der Warenkorb ist der Pfad, den man am leichtesten versehentlich
    // nimmt - er sitzt in der Zeile direkt neben „Menge erhöhen", und die beiden
    // bedeuten das Gegenteil voneinander (Critique 2026-07-30).
    announceTransfer({ message, addedIds });
  } catch (err) {
    showToast(errorSentence(err), 'danger');
  } finally {
    if (btn) btn.disabled = false;
  }
}
