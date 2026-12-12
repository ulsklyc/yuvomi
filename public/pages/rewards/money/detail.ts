/**
 * Pocket money: the account of one member with its ledger.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { openModal, captureOpenContext, isModalContextCurrent } from '/components/modal.js';
import { avatar, icons, content } from '../common.ts';
import { fmtMoney, moneyAccount, moneyPlanLine, moneyLedgerRowHtml } from './format.ts';
import type { MoneyLedgerRow } from '../types.ts';

export async function openMoneyDetail(memberId: number) {
  const account = moneyAccount(memberId);
  if (!account) return;
  // Kommt die Antwort erst, nachdem der Nutzer einen anderen Dialog geoeffnet
  // oder die Seite verlassen hat, geht dieser Dialog nicht mehr auf (#1997).
  const context = captureOpenContext();
  let ledger: MoneyLedgerRow[] = [];
  try {
    ledger = (await api.get(`/rewards/money/ledger?user_id=${memberId}&limit=20`)).data || [];
  } catch { /* Historie optional */ }
  if (!isModalContextCurrent(context)) return;
  const rows = ledger.length
    ? ledger.map(moneyLedgerRowHtml).join('')
    : `<li class="list-row rw-ledger-row rw-ledger-row--compact"><p class="list-row__meta rw-ledger-row__meta">${esc(t('rewards.emptyLedgerTitle'))}</p></li>`;
  openModal({
    title: `${t('rewards.money.title')} · ${account.display_name}`,
    content: `
      <div class="rw-detail-head">
        ${avatar(account, 52)}
        <div>
          <p class="rw-detail-points"><strong>${esc(fmtMoney(account.balance_minor, account))}</strong></p>
          <p class="rw-detail-hint">${esc(moneyPlanLine(account.plan))}</p>
        </div>
      </div>
      <ul class="rw-ledger rw-ledger--compact row-divided">${rows}</ul>`,
    onSave: (panel: HTMLElement) => icons(panel),
  });
}

// --------------------------------------------------------
// Refresh + Entry
// --------------------------------------------------------
