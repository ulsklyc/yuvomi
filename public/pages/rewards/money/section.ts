/**
 * Pocket money: the section of the overview with one row per account.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { rowMenuHtml } from '/utils/row-action.js';
import { state } from '../state.ts';
import { isAdmin, readOnly, avatar } from '../common.ts';
import { fmtMoney, moneyAccounts, moneyAccount, moneyPlanLine, moneyCandidates } from './format.ts';
import { openMoneyRequestModal } from './request.ts';
import { openMoneyBookModal } from './book.ts';
import { openMoneyPlanModal } from './plan.ts';
import { openMoneyAccountModal, closeMoneyAccount } from './account.ts';
import { openMoneyDetail } from './detail.ts';
import type { MoneyAccount } from '../types.ts';

export function renderMoneyRow(account: MoneyAccount) {
  const mine = account.id === state.overview?.me;
  const manage = isAdmin() && !readOnly();
  // Eltern buchen direkt und pflegen den Plan; das Kind stellt Anfragen. Wer
  // beides waere (ein Elternteil mit eigenem Konto), bucht.
  // EIN EHEMALIGES KONTO (deaktiviert, mit Restguthaben) wird nur noch
  // ausgezahlt: eine Handlung, kein Plan. Der Server schickt es nur Eltern.
  const actions = manage && account.former ? `
        <div class="rw-standing__actions">
          <button class="btn btn--secondary btn--sm" type="button" data-money-book="${account.id}">
            <i data-lucide="banknote" aria-hidden="true"></i>${esc(t('rewards.money.debit'))}
          </button>
        </div>`
    : manage ? `
        <div class="rw-standing__actions">
          <button class="btn btn--secondary btn--sm" type="button" data-money-book="${account.id}">
            <i data-lucide="banknote" aria-hidden="true"></i>${esc(t('rewards.money.book'))}
          </button>
          ${/* PLAN UND SCHLIESSEN IM MEHR-KNOPF (R21, D10 Zeilen-Endzone:
                EINE sichtbare Handlung, dahinter der Mehr-Knopf). Hier standen
                Buchen, ein Plan-Zeichen und ein Schliessen-Kreuz nebeneinander -
                drei Knoepfe, zwei davon ohne Wort. Die Eintraege tragen dieselben
                Haken wie die Knoepfe vorher (wireMoney). Schliessen nur, wo der
                Server sagt, dass nichts mehr daran haengt (kein Plan, Saldo
                null, nichts offen) - sonst wiese er es ab. */ ''}
          ${rowMenuHtml({
            id: `rw-money-menu-${account.id}`,
            label: t('common.moreActionsNamed', { name: account.display_name }),
            items: [
              { action: 'money-plan', icon: 'calendar-clock', label: t('rewards.money.planTitle'), attrs: { 'data-money-plan': account.id } },
              account.closable
                ? { action: 'money-close', icon: 'x', label: t('rewards.money.closeAccount'), danger: true, attrs: { 'data-money-close': account.id } }
                : null,
            ],
          })}
        </div>`
    : (mine && !account.former && !readOnly()) ? `
        <div class="rw-standing__actions">
          <button class="btn btn--secondary btn--sm" type="button" data-money-request="withdrawal" data-member="${account.id}"
                  ${account.balance_minor > 0 ? '' : 'disabled'}>
            <i data-lucide="arrow-up-from-line" aria-hidden="true"></i>${esc(t('rewards.money.withdraw'))}
          </button>
          ${/* Einzahlen ist die seltenere Anfrage: Eintrag im Mehr-Knopf
                (R21, D10), Abheben bleibt die eine sichtbare Handlung. */ ''}
          ${rowMenuHtml({
            id: `rw-money-menu-${account.id}`,
            label: t('common.moreActionsNamed', { name: account.display_name }),
            items: [
              { action: 'money-deposit', icon: 'arrow-down-to-line', label: t('rewards.money.deposit'), attrs: { 'data-money-request': 'deposit', 'data-member': account.id } },
            ],
          })}
        </div>` : '';
  return `
    <li class="list-row rw-standing rw-money">
      <button class="rw-standing__id" type="button" data-money-member="${account.id}"
              aria-label="${esc(`${account.display_name}, ${fmtMoney(account.balance_minor, account)}. ${t('rewards.openDetails')}`)}">
        ${avatar(account, 40)}
        <span class="rw-standing__idtext">
          <span class="rw-standing__name">${esc(account.display_name)}${account.former ? ` <span class="rw-tag">${esc(t('settings.memberFormerBadge'))}</span>` : ''}</span>
          <span class="rw-standing__points"><strong>${esc(fmtMoney(account.balance_minor, account))}</strong></span>
        </span>
      </button>
      <div class="rw-standing__progress">
        <p class="rw-progress__label${account.plan && !account.plan.paused ? '' : ' rw-progress__label--muted'}">${esc(moneyPlanLine(account.plan))}</p>
      </div>
      ${actions}
    </li>`;
}

export function renderMoneySection() {
  if (!state.money) return '';
  const accounts = moneyAccounts();
  const manage = isAdmin() && !readOnly();
  const canOpen = manage && moneyCandidates().length > 0;
  // Ohne Konto und ohne die Moeglichkeit, eines zu eroeffnen, gibt es nichts
  // zu zeigen - auch keine Ueberschrift ueber einer leeren Liste. Wer eines
  // eroeffnen kann, sieht ohne Konto einen Satz im selben Traeger.
  if (!accounts.length && !canOpen) return '';
  const setUp = canOpen ? `
          <button class="btn btn--secondary btn--sm rw-money-setup" type="button"><i data-lucide="piggy-bank" aria-hidden="true"></i>${esc(t('rewards.money.setUp'))}</button>` : '';
  return `
      <section class="rw-section rw-money-section">
        <div class="rw-section__head">
          <h2 class="rw-section__title u-section-title">${esc(t('rewards.money.title'))}</h2>
          ${setUp}
        </div>
        <ul class="row-carrier rw-standings">${accounts.length
    ? accounts.map(renderMoneyRow).join('')
    : `<li class="list-row rw-money-empty"><p class="list-row__meta">${esc(t('rewards.money.empty'))}</p></li>`}</ul>
      </section>`;
}

export function wireMoney(el: HTMLElement) {
  el.querySelector('.rw-money-setup')?.addEventListener('click', () => openMoneyAccountModal());
  el.querySelectorAll<HTMLElement>('[data-money-close]').forEach((btn) => {
    btn.addEventListener('click', () => closeMoneyAccount(moneyAccount(Number(btn.dataset.moneyClose))));
  });
  el.querySelectorAll<HTMLElement>('[data-money-member]').forEach((btn) => {
    btn.addEventListener('click', () => openMoneyDetail(Number(btn.dataset.moneyMember)));
  });
  el.querySelectorAll<HTMLElement>('[data-money-request]').forEach((btn) => {
    btn.addEventListener('click', () => openMoneyRequestModal(btn.dataset.moneyRequest as 'withdrawal' | 'deposit', Number(btn.dataset.member)));
  });
  el.querySelectorAll<HTMLElement>('[data-money-book]').forEach((btn) => {
    btn.addEventListener('click', () => openMoneyBookModal(Number(btn.dataset.moneyBook)));
  });
  el.querySelectorAll<HTMLElement>('[data-money-plan]').forEach((btn) => {
    btn.addEventListener('click', () => openMoneyPlanModal(Number(btn.dataset.moneyPlan)));
  });
}
