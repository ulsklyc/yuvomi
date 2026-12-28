/**
 * Pocket money: the account of one member with its ledger.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { openModal, beginModalOpen } from '/components/modal/index.ts';
import { avatar, icons, dialogBody } from '../common.ts';
import { fmtMoney, moneyAccount, moneyPlanLine, moneyLedgerRowHtml } from './format.ts';
import type { MoneyLedgerRow } from '../types.ts';

export async function openMoneyDetail(memberId: number) {
  const account = moneyAccount(memberId);
  if (!account) return;
  // Kommt die Antwort erst, nachdem der Nutzer einen anderen Dialog geoeffnet
  // oder die Seite verlassen hat, geht dieser Dialog nicht mehr auf (#1997).
  const wish = beginModalOpen();
  let ledger: MoneyLedgerRow[] = [];
  try {
    ledger = (await api.get(`/rewards/money/ledger?user_id=${memberId}&limit=20`)).data || [];
  } catch { /* Historie optional */ }
  if (wish.aborted) return;
  const rows = ledger.length
    ? ledger.map(moneyLedgerRowHtml)
    : html`<li class="list-row rw-ledger-row rw-ledger-row--compact"><p class="list-row__meta rw-ledger-row__meta">${t('rewards.emptyLedgerTitle')}</p></li>`;
  openModal({
    title: `${t('rewards.money.title')} · ${account.display_name}`,
    mount: dialogBody(html`
      <div class="rw-detail-head">
        ${avatar(account, 52)}
        <div>
          <p class="rw-detail-points"><strong>${fmtMoney(account.balance_minor, account)}</strong></p>
          <p class="rw-detail-hint">${moneyPlanLine(account.plan)}</p>
        </div>
      </div>
      <ul class="rw-ledger rw-ledger--compact row-divided">${rows}</ul>`),
    onSave: (panel: HTMLElement) => icons(panel),
  });
}

// --------------------------------------------------------
// Refresh + Entry
// --------------------------------------------------------
