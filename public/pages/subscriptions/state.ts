/**
 * The data state of the subscriptions page (`state`, the name the tests reach), the page instance
 * that owns an answer, the deletes still in their undo window, the module state that more than
 * one part reads or writes (`subsState`), and the hooks through which a lower part redraws or
 * opens a dialog of a higher one (`subsHooks`).
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import type { PageOwner, SubscriptionsHooks, SubscriptionsModuleState, SubscriptionsPageState } from './types.ts';

export const state: SubscriptionsPageState = {
  subscriptions: [],
  summary: null,
  meta: { categories: [], payment_methods: [], billing_cycles: [] },
  settings: { monthly_budget: 0, base_currency: 'EUR' },
  budgetMonthStart: 1,
  rates: null,
  query: '',
  categoryId: '',
  paymentMethodId: '',
  status: 'all',
  sort: 'due',
  user: null,
};
export function pageOwner(): PageOwner {
  return { el: subsState.container, gen: subsState.pageGeneration };
}
export function isCurrentOwner(owner: PageOwner | null | undefined) {
  return Boolean(owner?.el) && subsState.container === owner!.el && subsState.pageGeneration === owner!.gen && owner!.el!.isConnected === true;
}

/**
 * Abos in der Ruecknahmefrist: lokal schon weg, am Server noch da, bis ihr
 * Loeschen nach der Frist des Toasts laeuft. Ein Neuladen in dieser Zeit
 * (Speichern eines anderen Abos) holte sie sonst zurueck.
 */
export const pendingDeletes = new Set<number>();

export const subsState: SubscriptionsModuleState = {
  container: null,

  /** Handle des geteilten Suchfelds (wirePageSearch) - Zuruecksetzen leert es mit. */
  searchField: null,

  /**
   * KEIN AELTERER STAND UEBER EINEM NEUEREN (#1909, Codex an #2001). Jedes Laden
   * zieht eine Nummer und uebernimmt sein Ergebnis nur, wenn seither kein
   * neueres gestartet ist. Ein ueberholtes Laden wartet auf das neueste und
   * meldet dessen Ergebnis: wer danach zeichnet oder einen Dialog neu aufbaut,
   * tut das mit dem frischen Stand, nicht mit dem, der beim Ueberholen noch da
   * war (Review zu #2003).
   */
  loadTicket: 0,

  latestLoad: null,

  /**
   * WEM EINE ANTWORT GEHOERT (#1909, Codex an #2001). Jeder Aufbau der Seite
   * (`render()`) ist eine eigene Instanz mit eigener Nummer. Eine Handlung haelt
   * ihre Instanz VOR dem Request fest (`pageOwner()`) und reicht sie durch: wer
   * sie erst nach der Antwort liest, bekommt nach "weg und zurueck" die NEUE
   * Seite, und eine spaete Antwort raeumte dort auf. Verglichen werden Nummer
   * und Knoten, und ob der Knoten noch im Dokument haengt - die Variable
   * `container` leert beim Verlassen niemand.
   */
  pageGeneration: 0,

  /**
   * Wohin der Fokus geht, wenn der Verwalten-Dialog nach einer Handlung neu
   * aufgebaut ist (#2152): jede Schreibhandlung schliesst ihn und baut ihn mit
   * dem frischen Stand neu (saveMetadata), und ohne Ziel fiele der Fokus auf den
   * Anfang - wer per Pfeiltaste am Griff schiebt, verloere nach einem Schritt
   * die Zeile. `{ kind, id, target: 'handle' | 'more', index }`: die Zeile
   * selbst, sonst die, die jetzt an `index` steht.
   */
  metaFocus: null,
};

/** Functions of a higher part that a lower part calls; index.ts installs them. */
export const subsHooks: SubscriptionsHooks = {
  renderContent: () => {},
  renderFilters: () => {},
  openSubscriptionModal: () => {},
  openMetadataModal: () => {},
  resetFilters: () => {},
};
