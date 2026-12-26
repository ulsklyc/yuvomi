/**
 * The two addresses of the page: the tabs, and the ledger as its own address `/rewards/history`.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { navigate } from '/shell/navigation.ts';
import { state, rewardsState } from './state.ts';

/* ZWEI REITER, DER VERLAUF IST EIN DRILL-DOWN (Critique R24, E8). "Punkte"
 * zeigte rechts den Verlauf und "Verlauf" rechts die Punktestaende - dieselben
 * zwei Bloecke auf zwei Reitern. Der Verlauf ist eine Vertiefung der Punkte:
 * "Verlauf ›" auf "Punkte" fuehrt hinein (`state.tab = 'ledger'`), "‹ Punkte"
 * und der Reiter fuehren zurueck. Ein Neuaufbau der Seite beginnt wieder auf
 * dem Reiter. */
export const TABS = ['overview', 'catalog'];

export const LEDGER = 'ledger';

/* DER VERLAUF IST EIN ORT (Critique R24 S8-F1, Ulas 28.10.). Bis dahin war er
 * nur ein Zustand der Seite: Browser- und Android-Zurueck verliessen das
 * Modul, Neuladen und ein Link landeten auf "Punkte". Jetzt hat er wie die
 * Bereiche der Gesundheit eine Adresse; der Router laedt dieselbe Seite, und
 * der Wechsel zwischen beiden Adressen ist eine Soft-Navigation ueber
 * `update()`. Die Route steht in shell/router/routes.ts (ROUTES), der Abschnitt der
 * Navigation bleibt `/rewards` (topLevelSection). */
const REWARDS_HISTORY_PATH = '/rewards/history';

export const REWARDS_PATH = '/rewards';

export function isHistoryPath(path: string | undefined) {
  return path === REWARDS_HISTORY_PATH;
}

/** In den Verlauf ueber seine Adresse - der Router ruft update(). */
export function openLedgerRoute() {
  if (state.tab === LEDGER) return;
  rewardsState._pushedFromPoints = true;
  navigate(REWARDS_HISTORY_PATH);
}

/** Zurueck auf "Punkte": der Verlaufseintrag davor, sonst die Adresse der Seite. */
export function closeLedgerRoute() {
  if (state.tab !== LEDGER) return;
  if (rewardsState._pushedFromPoints) {
    rewardsState._pushedFromPoints = false;
    history.back();
  } else {
    navigate(REWARDS_PATH);
  }
}
