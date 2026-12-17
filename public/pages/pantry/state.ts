/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { todayKey } from '/shared/date.js';
import type { PantryPageState, PantryIntent, PantryModuleState, PantryHooks } from './types.ts';

export const state: PantryPageState = {
  items: [],
  /** Die Haushaltsprodukte ueber den Chargen (#1448), auch die ohne Charge. */
  products: [],
  locations: [],
  categories: [],
  /** Einkaufslisten - erst beim ersten „Auf die Einkaufsliste" nachgeladen. */
  lists: null,
  query: '',
  filter: 'all',
  /** Einmal pro Render eingefroren: sonst könnte ein über Mitternacht offener
   *  Tab Zeilen unterschiedlich bewerten, je nachdem wann sie gezeichnet wurden. */
  todayKey: todayKey(),
};

/**
 * DIE ABSICHT, NICHT DER STAND - dieselbe Trennung wie im Einkauf.
 *
 * `state.items` traegt ausschliesslich, was der Server zuletzt gesagt hat. Was
 * der Nutzer WILL, steht hier: id -> { quantity, seq, timer, flush }. Die Zeile
 * zeigt die Ueberlagerung (`withIntent`).
 *
 * Der Vorlaeufer vermischte beides in `item.quantity`. Dann braucht ein
 * Fehlschlag eine Ruecksprung-Grundlage, und die wurde ueber vier
 * Review-Runden hinweg immer wieder falsch: mal vom alten Schnappschuss
 * ueberschrieben, mal am bestaetigten Wert vorbei, mal aus dem Offline-Cache.
 * Getrennt gehalten gibt es sie nicht mehr - ein Ruecksprung ist das ENTFERNEN
 * der Absicht.
 *
 * Drei Regeln:
 *   - Ein Schritt setzt die Absicht (entprellt, deshalb Timer und `flush`).
 *   - Scheitert der Schreibvorgang, faellt sie.
 *   - Bestaetigt der Server, wandert der Wert in den Serverstand und die
 *     Absicht faellt - geschuetzt von `settledAt`, damit eine Antwort, die
 *     vorher losgeschickt wurde, ihn nicht zurueckdreht.
 */
export const intents = new Map<number, PantryIntent>();

/**
 * ONE WRITE AT A TIME PER BATCH (#3307): the stepper's PATCH, a take and its
 * undo. They speak in two languages - the stepper sends the quantity the row
 * showed (absolute), a take and its undo send an amount the server adds or
 * subtracts (a delta). In flight side by side, whichever arrives last wins: an
 * undo pressed while a step's PATCH was on its way could be overwritten by it,
 * or overtake it. In a row, every write starts from what the one before left.
 *
 * Holds the end of each batch's queue; it never rejects, so one failed write
 * does not stop the next. A request that never settles holds the queue of its
 * batch: later steps of that batch are shown and wait (api.js sets no fetch
 * timeout), the pagehide flush included (see `flush` in adjustQuantity).
 * @type {Map<number, Promise<void>>}
 */
export const writeQueues = new Map<number, Promise<void>>();

/**
 * Batches whose stock is unknown since a take or undo whose outcome stayed
 * open (#3307): booked or not, nobody knows. A step tapped meanwhile was
 * counted from the stock the row showed, so before its absolute PATCH goes out
 * it reads the stock and moves by what it finds (settleUnknownStock); a
 * reload that lands first does the same. If the stock cannot be read
 * (offline), the step falls like a failed write and the batch stays unknown.
 * @type {Set<number>}
 */
export const unknownStock = new Set<number>();

/**
 * Products whose batches are open (product keys, see productKeyOf). Held for
 * the visit of the page only, like the open overdue group on the dashboard:
 * a redraw after a step or a save keeps it, a new visit starts collapsed.
 */
export const expandedProducts = new Set<string>();

/**
 * Batches deleted but still inside the undo window (removeItem). They stay in
 * `state.items` until the delete commits, so a product row would otherwise go
 * on counting the batch the user has just swiped away.
 */
export const pendingDeletes = new Set<number>();

/**
 * Products without batches deleted but still inside the undo window
 * (removeProduct). productSections() leaves them out, so a redraw in the window
 * (a search, a chip) does not bring the row back before the delete commits.
 */
export const pendingProductDeletes = new Set<number>();

export const QUANTITY_DEBOUNCE_MS = 450;

export const settledAt = new Map<number, number>();

/** The former module lets of pantry.js, as fields of ONE object: an import is read-only. */
export const pantryMod: PantryModuleState = {
  _container: null,
  /** Handle des geteilten Suchfelds (setValue/clear), gesetzt in render(). */
  _search: null,
  /** Nur fuer Tests, gesetzt ueber __test (test-hooks.ts). */
  QUANTITY_DEBOUNCE_MS_OVERRIDE: null,
  /** Monotone Folgenummer, die überholte PATCH-Antworten erkennbar macht. */
  _quantitySeq: 0,
  /** Monotone Nummer je Ladevorgang, und wann ein Artikel zuletzt bestaetigt wurde. */
  _pantryLoadSeq: 0,
  _pantryAppliedLoad: 0,
  /**
   * Zuletzt ins Sichtfeld geholter Filter. Ohne dieses Gedächtnis rief jeder
   * Re-Render `scrollIntoView` auf - und weil `adjustQuantity` die Leiste bei
   * jedem ±-Tap neu zeichnet, riss ein einziger Tap die manuell zurückgescrollte
   * Leiste wieder weg und schob den „Alle"-Ausgang aus dem Bild (Critique P1).
   */
  _scrolledFilter: null,
  _quantityFlushBound: false,
};

/** The calls from a lower part up into a higher one, installed by index.ts. */
export const pantryHooks: PantryHooks = {
  renderList: null,
};
