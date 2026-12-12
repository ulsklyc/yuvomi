/**
 * The catalog tab: the reward cards.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { rowActionHtml } from '/utils/row-action.js';
import { state } from '../state.ts';
import { isAdmin, actingAsDisplay, readOnly, fmtPoints, pointsLabel, emptyState, icons, balances, redeemVerb } from '../common.ts';
import { openRedeemModal } from '../dialogs/redeem.ts';
import { openRewardModal } from '../dialogs/reward.ts';
import type { RewardItem } from '../types.ts';

function affordabilityFor(cost: number): { canRedeem: boolean; short: number | null } {
  // Für Nicht-Admin (eigener Saldo): kann ich einlösen?
  const me = state.overview?.me;
  const enrolledMe = balances().find((b) => b.id === me);
  if (isAdmin()) return { canRedeem: true, short: 0 };
  if (!enrolledMe) return { canRedeem: false, short: null };
  return { canRedeem: enrolledMe.balance >= cost, short: Math.max(0, cost - enrolledMe.balance) };
}

export function renderRewardCard(item: RewardItem) {
  const inactive = item.is_active === 0;
  const aff = affordabilityFor(item.cost);
  // AM TABLETT TRAEGT DER KATALOG KEINEN EINLOESE-KNOPF. Er ruft die Auswahl
  // ohne Person auf - fuer einen Menschen ist das richtig, weil „ich" die
  // Antwort ist. Am Display ist es niemand, und ein Knopf, der erst nach einer
  // Person fragen muesste, waere ein zweiter Weg zu derselben Handlung. Der
  // eine Weg steht in der Personenliste, wo die Person schon feststeht.
  //
  // `readOnly()` daneben schliesst denselben Knopf aus einem anderen Grund aus:
  // ein MENSCH mit `rewards: read` darf gar nicht einloesen. Zwei Gruende, eine
  // Wirkung - deshalb stehen sie als getrennte Bedingungen und nicht als eine.
  // Vergriffen schliesst den Knopf aus demselben Grund aus wie „inaktiv": es
  // gibt nichts mehr herzugeben. Der Zustand bleibt als Etikett stehen.
  const soldOut = item.remaining === 0;
  const canRedeemBtn = !actingAsDisplay() && !readOnly()
    && !inactive && !soldOut && (isAdmin() || aff.canRedeem !== false) && (isAdmin() || balances().some((b) => b.id === state.overview?.me));
  const shortHint = !isAdmin() && aff.short != null && aff.short > 0
    ? `<span class="rw-reward-card__short">${esc(t('rewards.pointsShort', { points: fmtPoints(aff.short) }))}</span>` : '';
  const unitsLine = item.remaining! > 0
    ? `<p class="rw-reward-card__units">${esc(t('rewards.unitsLeft', { n: fmtPoints(item.remaining) }))}</p>` : '';
  return `
    <article class="rw-reward-card${inactive ? ' rw-reward-card--inactive' : ''}">
      <div class="rw-reward-card__icon" aria-hidden="true">${item.icon ? esc(item.icon) : '<i data-lucide=\"gift\"></i>'}</div>
      <div class="rw-reward-card__body">
        <p class="rw-reward-card__name">${esc(item.name)}${inactive ? ` <span class="rw-tag">${esc(t('rewards.inactive'))}</span>` : ''}${soldOut ? ` <span class="rw-tag">${esc(t('rewards.soldOut'))}</span>` : ''}</p>
        ${item.description ? `<p class="rw-reward-card__desc">${esc(item.description)}</p>` : ''}
        ${unitsLine}
      </div>
      <div class="rw-reward-card__foot">
        <span class="rw-cost"><i data-lucide="coins" class="icon-md" aria-hidden="true"></i>${esc(pointsLabel(item.cost))}</span>
        <div class="rw-reward-card__actions">
          ${isAdmin() && !readOnly() ? rowActionHtml({ icon: 'pencil', label: t('common.editNamed', { name: item.name }), attrs: { 'data-edit': item.id } }) : ''}
          ${canRedeemBtn ? `<button class="btn btn--secondary btn--sm" type="button" data-redeem-item="${item.id}"><i data-lucide="gift" class="icon-md" aria-hidden="true"></i>${esc(redeemVerb())}</button>` : shortHint}
        </div>
      </div>
    </article>`;
}

export function renderCatalog(el: HTMLElement) {
  el.replaceChildren();
  const items = state.catalog || [];
  // „Praemien" unter dem Reiter „Praemien" nennt die Ebene ein zweites Mal:
  // die Ueberschrift haelt die Gliederung, sie steht nicht da (`.sr-only`,
  // test-typography.js). Bis R16 trug sie ein Icon vor dem Wort - genau das
  // machte den Guard blind, und am Desktop stand der Titel sichtbar da.
  const header = isAdmin() ? `
      <h2 class="sr-only">${esc(t('rewards.tabCatalog'))}</h2>` : '';
  if (!items.length) {
    const action = isAdmin() && !readOnly()
      // Sekundaer: der FAB "Praemie" steht daneben (Kanon D5, R23 D14).
      ? { label: t('rewards.addReward'), icon: 'plus', tone: 'secondary', className: 'rw-add-reward' }
      : null;
    el.insertAdjacentHTML('beforeend',
      `<div class="rewards-content__inner">${emptyState('gift', t('rewards.emptyCatalogTitle'), isAdmin() ? t('rewards.emptyCatalogAdmin') : t('rewards.emptyCatalogMember'), action)}</div>`);
  } else {
    el.insertAdjacentHTML('beforeend', `
      <div class="rewards-content__inner">
        <section class="rw-section rw-section--wide">
          ${header}
          <div class="rw-reward-grid">${items.map(renderRewardCard).join('')}</div>
        </section>
      </div>`);
  }
  el.querySelector('.rw-add-reward')?.addEventListener('click', () => openRewardModal(null));
  el.querySelectorAll<HTMLElement>('[data-edit]').forEach((b) => b.addEventListener('click', () => {
    openRewardModal(items.find((x) => x.id === Number(b.dataset.edit)));
  }));
  el.querySelectorAll<HTMLElement>('[data-redeem-item]').forEach((b) => b.addEventListener('click', () => {
    openRedeemModal(null, Number(b.dataset.redeemItem));
  }));
  icons(el);
}

// --------------------------------------------------------
// Tab: Verlauf
// --------------------------------------------------------
