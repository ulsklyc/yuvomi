/**
 * The data state of the rewards page (`state`, the name the tests reach), the module state that
 * more than one part reads or writes (`rewardsState`), and the hook through which a dialog
 * redraws the active tab of the shell above it.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import type { RewardsHooks, RewardsModuleState, RewardsPageState } from './types.ts';

export const state: RewardsPageState = {
  tab: 'overview',
  user: null,
  overview: null,      // { balances, catalog, pendingCount, isAdmin, me }
  catalog: [],
  ledger: [],
  recentLedger: null,  // letzte Buchungen fuer die Seitenspalte der Uebersicht; null = unbekannt
  redemptions: [],     // pending requests (admin) or own requests
  participants: [],    // admin only
  ledgerFilter: null,  // user_id | null
  prevBalances: new Map(), // für Count-up: Salden vor dem letzten Neuladen
  /** Fuer wen dieses Wandtablett einloesen darf (#1209) - leer fuer jeden Menschen. */
  displayPeople: [],
  /** Taschengeld (#1734): { currency, minor_unit, accounts, candidates }; null = unbekannt. */
  money: null,
};

export const rewardsState: RewardsModuleState = {
  /** Kam der Verlauf aus "Punkte" (dann ist Zurueck der Weg hinaus, wie in der Gesundheit)? */
  _pushedFromPoints: false,
  /** Der Container des letzten render(); update() zeichnet nur in eine stehende Seite. */
  _container: null,
};

/**
 * Functions of a higher part that a lower part calls; index.ts installs them when it loads,
 * before render() can run. Until then each one does nothing.
 */
export const rewardsHooks: RewardsHooks = {
  refreshActiveTab: async () => {},
};
