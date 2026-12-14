/**
 * Page: Rewards
 * Purpose: points per member, the reward catalog with a parent's approval, the points ledger,
 *          and pocket money (#1734). Points are earned by completing tasks (tasks module,
 *          field "points").
 *
 * Entry of the rewards page: render(), update() (the soft navigation between `/rewards` and
 * `/rewards/history`) and the internals the tests reach (__test). The parts are ordered from the
 * bottom up (a part imports only parts before it): types, state, route, common, money/format,
 * data, views/ledger, the dialogs (redeem, bonus, reward, participants, member-detail), the
 * pocket money dialogs (money/request, book, plan, account, detail), money/section,
 * views/catalog, views/overview, shell, this entry. A dialog redraws the active tab through
 * `rewardsHooks.refreshActiveTab` (state.ts), which this entry installs.
 */

import { state, rewardsState, rewardsHooks } from './state.ts';
import { TABS, LEDGER, isHistoryPath, openLedgerRoute, closeLedgerRoute } from './route.ts';
import { readOnly, content } from './common.ts';
import { fmtMoney, minorToAmountInput, moneyPlanLine, moneyCandidates, moneyAmountProblem, decimalToMinor, moneyRowKind, moneyLedgerRowHtml } from './money/format.ts';
import { ledgerReason, renderLedger } from './views/ledger.ts';
import { decideRedemption, openRedeemModal } from './dialogs/redeem.ts';
import { openBonusModal } from './dialogs/bonus.ts';
import { openParticipantsModal } from './dialogs/participants.ts';
import { openMemberDetail } from './dialogs/member-detail.ts';
import { openMoneyBookModal } from './money/book.ts';
import { openMoneyPlanModal, removeMoneyPlan } from './money/plan.ts';
import { openMoneyAccountModal, closeMoneyAccount } from './money/account.ts';
import { openMoneyDetail } from './money/detail.ts';
import { renderMoneyRow, renderMoneySection } from './money/section.ts';
import { renderRewardCard, renderCatalog } from './views/catalog.ts';
import { renderStandingRow, renderOwnCard, renderSetupHints, renderPendingPanel, renderOverview, handleSetupStep } from './views/overview.ts';
import { tabButton, renderShell, enterLedger, leaveLedger, renderCurrentTab, refreshActiveTab } from './shell.ts';
import type { RewardsUser } from './types.ts';

rewardsHooks.refreshActiveTab = refreshActiveTab;

/**
 * Reine Markup-Funktionen fuer die Tests. Sie brauchen `state`, also steht er
 * mit darin: eine Punktestandzeile ohne Katalog und ohne `overview.me` liesse
 * sich sonst nicht stellen.
 */
export const __test = {
  renderStandingRow, renderOwnCard, renderRewardCard, renderPendingPanel, renderSetupHints,
  readOnly, state,
  // R10 L7: Kopf und Inhalt teilen je Reiter eine Kante (test-dashboard-rewards.js).
  renderCatalog, renderLedger, renderOverview, handleSetupStep,
  // #1607: der Verlaufssatz einer Gegenbuchung.
  ledgerReason,
  // #1734: Taschengeld.
  renderMoneySection, renderMoneyRow, moneyLedgerRowHtml, moneyRowKind, moneyPlanLine, fmtMoney,
  minorToAmountInput, moneyAmountProblem, decimalToMinor, removeMoneyPlan, decideRedemption, openMoneyPlanModal, openMoneyBookModal,
  openMoneyAccountModal, closeMoneyAccount,
  // #1997: Dialoge, die erst nach dem Laden aufgehen (test-late-modal-open.js).
  openParticipantsModal, openMemberDetail, openMoneyDetail,
  // Die Praemie, deren Knopf den Dialog oeffnet, steht vorgewaehlt (catalog.ts).
  openRedeemModal,
  // R24 (E8, G2-Belohnungen-P3-1/P3-3): Bonus als Gutschrift/Abzug, Taschengeld fuer Kinder, zwei Reiter.
  openBonusModal, moneyCandidates, TABS, tabButton,
  // R24 S8-F1: der Verlauf als Adresse.
  openLedgerRoute, closeLedgerRoute, isHistoryPath,
};

export async function render(container: HTMLElement, { user }: { user?: RewardsUser | null } = {}) {
  state.user = user || null;
  // Die Adresse entscheidet: `/rewards/history` (Neuladen, Link, Zurueck in
  // einen Verlaufseintrag) oeffnet den Verlauf, `/rewards` einen Reiter.
  rewardsState._pushedFromPoints = false;
  if (isHistoryPath(location.pathname)) state.tab = LEDGER;
  else if (!TABS.includes(state.tab)) state.tab = 'overview';
  rewardsState._container = container;
  renderShell(container);
  await renderCurrentTab(container);
}

/**
 * Soft-Navigation zwischen `/rewards` und `/rewards/history` (Router,
 * utils/router-navigate.js). Hinein und hinaus ist der Ebenenwechsel von E8
 * (swapRegion); ein Neuaufbau entfaellt.
 * @returns {Promise<boolean>} false, wenn die Seite nicht steht - dann rendert der Router neu
 */
export async function update({ path, user }: { path?: string; user?: RewardsUser | null } = {}) {
  if (!rewardsState._container?.isConnected || !content()) return false;
  if (user) state.user = user;
  if (isHistoryPath(path)) {
    await enterLedger(rewardsState._container);
  } else {
    rewardsState._pushedFromPoints = false;
    await leaveLedger(rewardsState._container);
  }
  return true;
}
