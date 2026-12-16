/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { mayWritePath } from '/utils/module-access.js';
import { pantryMod, state } from './state.ts';
import type { PantryItem } from './types.ts';

/**
 * Darf dieses Konto in den Vorrat schreiben? Regel 1 in utils/module-access.js.
 * Als Funktion, damit jedes Neuzeichnen neu fragt.
 *
 * WAS BEI `read` BLEIBT: Suche, Filterchips, die Zeile mit
 * Menge, MHD und Badges als ZEICHEN - und der Tipp auf sie, der dann die
 * Leseansicht oeffnet (Regel 9). WAS GEHT: der Stepper, der Bearbeiten-Dialog
 * samt Loeschen, das Anlegen (FAB und Leerzustand), die Lagerort-Verwaltung und
 * der Loesch-Wisch (Regel 3). DER WARENKORB FOLGT NICHT DIESEM RECHT: er
 * schreibt in den Einkauf und fragt `mayTransferPantryToShopping()` (Regel 8) -
 * mit `pantry: read` und `shopping: write` bleibt er also stehen, und der
 * Server nimmt den Uebertrag an.
 *
 * KEIN WANDTABLETT: ein Display fuehrt `pantry` nicht in seiner Scope-Liste
 * (server/display-scopes.js) und erreicht diese Seite nicht; ein
 * `actingAsDisplay()` davor braucht es hier nicht.
 */
export function readOnly() {
  return !mayWritePath('/pantry');
}

/**
 * Die `data-action`s der Liste, die NICHT in den Vorrat schreiben - eine
 * Positivliste wie in shopping.js: eine morgen ergaenzte Schreib-Aktion ist bei
 * `read` zu, bis sie hier ausdruecklich steht. `to-shopping` schreibt in den
 * Einkauf und traegt seinen eigenen Riegel (`sendToShopping`).
 */
export const READ_SAFE_ACTIONS = new Set(['details', 'to-shopping', 'toggle-product', 'to-shopping-product']);

export const PANTRY_ROW = '.pantry-swipe[data-swipe-id]';

/** Sagt eine Bestandsänderung über die eine geteilte Live-Region der Seite an. */
export function announce(message: string): void {
  const region = pantryMod._container?.querySelector('#pantry-live');
  if (region) region.textContent = message;
}

/** Aktualisiert Menge, Badges und Leer-Zustand einer Zeile ohne Listen-Rebuild. */
/**
 * Die Zeile eines Artikels, wie sie JETZT im Dokument steht.
 *
 * Nach einer Auffrischung hat `renderList()` die Liste neu gebaut; die beim
 * Schritt festgehaltene Zeile haengt dann an nichts mehr, und ein
 * Zurueckzeichnen darauf waere unsichtbar. Findet sich keine angehaengte
 * Zeile, ist die Seite verlassen - dann bleibt es beim State.
 */
export function liveRow(id: number, fallback: HTMLElement | null): HTMLElement | null {
  const el = pantryMod._container?.querySelector<HTMLElement>(`.pantry-row[data-id="${id}"]`);
  if (el?.isConnected) return el;
  return fallback?.isConnected ? fallback : null;
}

// --------------------------------------------------------
// Take an amount (#1891)
// --------------------------------------------------------

/*
 * "TAKE AN AMOUNT" STANDS IN THE ITEM DIALOG, UNDER THE QUANTITY: 30 g of
 * butter for a roux, from a batch of 250 g, typed instead of worked out. The
 * dialog is where an exact amount went before (the new quantity, the sum done
 * in the head), so the action sits where the question is asked, and the row
 * keeps its three targets: cart, minus, plus. A more button there would be a
 * fourth (the named exception of D10 in DESIGN.md), and the fixed steps stay
 * the fast path for "one more, one less". A product row with several batches
 * has no dialog and no take: an amount comes from one batch, and which one is
 * a question for #1448.
 *
 * The server subtracts (`POST /pantry/:id/take`), so two people taking from
 * the same batch both count. More than there is sets the batch to 0, and the
 * toast says so; its undo puts back what was really taken (R23, D6: a status
 * action asks nothing first and offers the way back).
 */

/**
 * A batch of the state by its id, or undefined. The state is filled from the
 * API, so its rows are plain objects.
 * @param {number} id
 * @returns {PantryItem | undefined}
 */
export function stateItem(id: number): PantryItem | undefined {
  return state.items.find((i) => i.id === id);
}
