/**
 * The points of one member: balance, next goal, recent rows.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { html, nothing } from 'lit-html';
import { openModal, closeModal, beginModalOpen } from '/components/modal/index.ts';
import { state } from '../state.ts';
import { isAdmin, actingAsDisplay, displayMayRedeemFor, readOnly, fmtPoints, avatar, icons, balances, nextRewardHint, goalPicker, wireGoalPickers, redeemVerb, dialogBody } from '../common.ts';
import { LEDGER_ICON, ledgerReason, decayBaseHtml, decayNoteHtml, requestNoteHtml } from '../views/ledger.ts';
import { openRedeemModal } from './redeem.ts';
import type { LedgerRow } from '../types.ts';

export async function openMemberDetail(memberId: number) {
  if (!balances().some((b) => b.id === memberId)) return;
  // Kommt die Antwort erst, nachdem der Nutzer einen anderen Dialog geoeffnet
  // oder die Seite verlassen hat, geht dieser Dialog nicht mehr auf (#1997).
  const wish = beginModalOpen();
  let ledger: LedgerRow[] = [];
  try {
    const res = await api.get(`/rewards/ledger?user_id=${memberId}&limit=12`);
    ledger = res.data || [];
  } catch { /* Historie optional */ }
  if (wish.aborted) return;
  // Read after the wait: a goal chosen on the card meanwhile is part of it.
  const member = balances().find((b) => b.id === memberId);
  if (!member) return;
  const hint = nextRewardHint(member);
  const rows = ledger.length ? ledger.map((row) => {
    const positive = row.delta > 0;
    return html`<li class="list-row rw-ledger-row rw-ledger-row--compact">
      <span class="rw-ledger-row__icon rw-ledger-row__icon--${row.type}"><i data-lucide="${LEDGER_ICON[row.type] || 'circle'}" aria-hidden="true"></i></span>
      <div class="list-row__main"><p class="list-row__name rw-ledger-row__reason">${ledgerReason(row)}</p><p class="list-row__meta rw-ledger-row__meta">${dateText(row.created_at)}${requestNoteHtml(row.note)}${decayNoteHtml(row)}</p></div>
      <span class="rw-delta ${positive ? 'rw-delta--pos' : 'rw-delta--neg'}">${decayBaseHtml(row)}${positive ? '+' : '−'}${fmtPoints(Math.abs(row.delta))}</span>
    </li>`;
  }) : html`<li class="list-row rw-ledger-row rw-ledger-row--compact"><p class="list-row__meta rw-ledger-row__meta">${t('rewards.emptyLedgerBody')}</p></li>`;
  const canRedeem = actingAsDisplay()
    ? displayMayRedeemFor(member.id)
    : (!readOnly() && (isAdmin() || member.id === state.overview?.me));
  openModal({
    title: member.display_name,
    // The goal chooser must not take the first focus of this reading view (an arrow
    // key would change the goal): it stays on the close button, as before the field.
    initialFocus: '.modal-panel__close',
    mount: dialogBody(html`
      <div class="rw-detail-head">
        ${avatar(member, 52)}
        <div>
          <p class="rw-detail-points"><strong>${fmtPoints(member.balance)}</strong> ${t('rewards.pointsUnit')}</p>
          ${hint ? html`<p class="rw-detail-hint">${hint.label}</p>` : nothing}
        </div>
      </div>
      ${goalPicker(member, 'dialog')}
      <ul class="rw-ledger rw-ledger--compact row-divided">${rows}</ul>
      ${canRedeem ? html`<div class="modal-panel__footer modal-panel__footer--plain">
        <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.close')}</button>
        <button type="button" class="btn btn--primary" id="rw-detail-redeem"><i data-lucide="gift" aria-hidden="true"></i>${redeemVerb()}</button>
      </div>` : nothing}`),
    onSave: (panel: HTMLElement) => {
      icons(panel);
      wireGoalPickers(panel, (goalId) => {
        const line = panel.querySelector('.rw-detail-hint');
        if (line) line.textContent = nextRewardHint({ ...member, goal_id: goalId })?.label ?? '';
      });
      (panel.querySelector('#rw-detail-redeem') as HTMLButtonElement | null)?.addEventListener('click', async () => {
        await closeModal({ force: true });
        openRedeemModal(memberId);
      });
    },
  });
}

// --------------------------------------------------------
// Taschengeld (#1734)
// --------------------------------------------------------

/*
 * EIN GELD-SALDO JE KIND, GETRENNT VON DEN PUNKTEN. Es gibt keinen Umtausch,
 * und der Abschnitt steht deshalb als eigener ueber den Punktestaenden: zwei
 * Zahlen, die nichts miteinander zu tun haben, in zwei Listen.
 *
 * WER HIER WAS SIEHT, ENTSCHEIDET DER SERVER (`moneyVisibleSql()` in
 * server/services/reward-money.js): das Kind sein Konto, Eltern alle. Diese
 * Seite haelt nur die HANDLUNGEN zurueck - bei `rewards: read` bleibt der Stand
 * stehen und die Knoepfe gehen, wie ueberall im Modul.
 */
