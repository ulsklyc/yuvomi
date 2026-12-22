/**
 * The overview tab: standings, the own card, setup hints, pending requests.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { draw, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { pageColumnsFrame } from '/utils/page-columns-frame.ts';
import { isRedeemable, nextRewardGoal } from '/utils/reward-goal.ts';
import { state } from '../state.ts';
import { openLedgerRoute } from '../route.ts';
import { runCountUps, isAdmin, actingAsDisplay, displayMayRedeemFor, readOnly, fmtPoints, pointsLabel, avatar, emptyState, icons, balances, balanceOf, nextRewardHint, redeemVerb } from '../common.ts';
import { isMoneyRequest, fmtMoney } from '../money/format.ts';
import { renderRecentLedger, requestNoteHtml } from './ledger.ts';
import { openRedeemModal, decideRedemption } from '../dialogs/redeem.ts';
import { openParticipantsModal } from '../dialogs/participants.ts';
import { openMemberDetail } from '../dialogs/member-detail.ts';
import { renderMoneySection, wireMoney } from '../money/section.ts';
import type { Redemption, RewardItem, RewardMember } from '../types.ts';

// Punktestände als gleichwertige Zeilenliste (bewusst flach, keine Rangliste-
// Hierarchie) — klar unterscheidbar vom Prämien-Kartengitter. Der Öffner ist ein
// echter Button (Tastatur/Screenreader), die Einlöse-Aktion separat daneben.
// Reicht der Saldo fuer IRGENDEINE aktive Praemie? Die Frage, die der
// Einloese-Knopf in der Punktestandzeile beantworten muss - `affordabilityFor`
// beantwortet sie fuer eine EINZELNE Praemie im Katalog.
function canAffordAny(balance: number) {
  return (state.catalog || []).some((c) => isRedeemable(c) && c.cost <= balance);
}

export function renderStandingRow(member: RewardMember): Markup {
  const hint = nextRewardHint(member.balance);
  const canRedeem = actingAsDisplay()
    ? displayMayRedeemFor(member.id)
    : (!readOnly() && (isAdmin() || member.id === state.overview!.me));
  /* DIE DECKUNG WAR NIE GEPRUEFT. `canRedeem` oben ist ein IDENTITAETS-Gate
   * (bin ich das, oder bin ich Elternteil), kein Kontostand. Emma sah mit 30
   * Punkten einen aktiven "Einloesen"-Knopf, waehrend die billigste Praemie 40
   * kostet - sie tippt und findet einen Katalog, in dem nichts geht, ohne einen
   * Satz, der das erklaert (Critique 2026-08-13). Die Pruefung gab es 150
   * Zeilen weiter im Katalog laengst; sie war hier nur nie angewandt.
   * Den Grund sagt die Zeile selbst schon: "Noch 10 bis 'Eine Stunde zocken'"
   * steht daneben und wandert in das aria-label des gesperrten Knopfes. */
  const affordable = isAdmin() || canAffordAny(member.balance);
  const prev = state.prevBalances?.get(member.id);
  const startVal = typeof prev === 'number' ? prev : member.balance;
  return html`
    <li class="list-row rw-standing">
      <button class="rw-standing__id" type="button" data-member=${member.id}
              aria-label="${`${member.display_name}, ${pointsLabel(member.balance)}. ${t('rewards.openDetails')}`}">
        ${avatar(member, 40)}
        <span class="rw-standing__idtext">
          <span class="rw-standing__name">${member.display_name}</span>
          <span class="rw-standing__points"><strong data-countup=${member.balance} data-from=${startVal}>${fmtPoints(startVal)}</strong> ${t('rewards.pointsUnit')}</span>
        </span>
      </button>
      <div class="rw-standing__progress">
        ${hint ? html`
          <!-- DER BALKEN IST EIN PROGRESSBAR (Critique 2026-08-10). Er hatte
               weder Rolle noch Wert: die Textzeile darunter rettete die
               Information, der Balken selbst existierte fuer Screenreader
               nicht. aria-valuetext traegt dieselbe Zeile, damit die Ansage
               "37 von 60 Punkten" lautet und nicht "62 Prozent" - der Prozent-
               wert ist hier die Ableitung, nicht die Aussage. -->
          <div class="rw-progress__track" role="progressbar"
               aria-label="${t('rewards.progressLabel')}"
               aria-valuenow="${Math.round(Math.max(0, Math.min(100, hint.pct)))}"
               aria-valuemin="0" aria-valuemax="100"
               aria-valuetext="${hint.label}"><div class="rw-progress__fill" style="--rw-progress:${Math.max(0, Math.min(1, hint.pct / 100))}"></div></div>
          <p class="rw-progress__label" aria-hidden="true">${hint.label}</p>`
        : html`<p class="rw-progress__label rw-progress__label--muted">${t('rewards.noRewardsYet')}</p>`}
      </div>
      ${canRedeem ? html`
        <div class="rw-standing__actions">
          <button class="btn btn--secondary btn--sm rw-redeem-open" type="button" data-member=${member.id}
                  ?disabled=${!affordable} aria-label=${affordable ? nothing : `${redeemVerb()}. ${hint?.label ?? ''}`}>
            <i data-lucide="gift" aria-hidden="true"></i>${redeemVerb()}
          </button>
        </div>` : nothing}
    </li>`;
}

/* DIE EIGENE KARTE (R20, Kinder-Standards). R19 hatte die eigene Zeile nach
 * oben geholt - aber es blieb dieselbe Zeile wie die der anderen, und damit
 * eine Rangliste mit einem Eintrag. Wer selbst sammelt, sieht hier seinen WEG:
 * der Stand als Zahl im Large-Title-Grad, daneben das naechste Ziel mit
 * Namen und Preis, dazwischen der Balken, und die eine Handlung, wenn der
 * Stand reicht. Kein Spiel-Look (rewards.css Kopf): keine Konfetti, keine
 * Sterne, der Modulton nur im Zeichen des Ziels - der Fuellstand traegt wie
 * ueberall die Stimme. Dieselbe Zielwahl wie Zeile und Kachel
 * (`nextRewardHint`, utils/reward-goal.js). */
export function renderOwnCard(member: RewardMember): Markup {
  const hint = nextRewardHint(member.balance);
  const goal = Number(member.balance) >= 0 ? nextRewardGoal(member.balance, state.catalog) : null;
  const target = goal && !goal.reached ? (goal.target as RewardItem) : null;
  const canRedeem = !readOnly() && canAffordAny(member.balance);
  const prev = state.prevBalances?.get(member.id);
  const startVal = typeof prev === 'number' ? prev : member.balance;
  const targetHtml = target ? html`
        <p class="rw-own__target">
          <span class="rw-own__target-icon" aria-hidden="true">${target.icon ? target.icon : html`<i data-lucide="gift" class="icon-md"></i>`}</span>
          <span class="rw-own__target-name">${target.name}</span>
          <span class="rw-own__target-cost">${pointsLabel(target.cost)}</span>
        </p>` : nothing;
  const progress = hint ? html`
        <div class="rw-progress__track rw-own__track" role="progressbar"
             aria-label="${t('rewards.progressLabel')}"
             aria-valuenow="${Math.round(Math.max(0, Math.min(100, hint.pct)))}"
             aria-valuemin="0" aria-valuemax="100"
             aria-valuetext="${hint.label}"><div class="rw-progress__fill" style="--rw-progress:${Math.max(0, Math.min(1, hint.pct / 100))}"></div></div>
        <p class="rw-own__hint" aria-hidden="true">${hint.label}</p>`
    : html`<p class="rw-own__hint rw-own__hint--muted">${t('rewards.noRewardsYet')}</p>`;
  return html`
      <section class="rw-section rw-section--own" aria-labelledby="rw-own-title">
        <h2 class="rw-section__title u-section-title" id="rw-own-title">${t('rewards.yourPoints')}</h2>
        <div class="rw-own" data-member=${member.id}>
          <p class="rw-own__balance">
            <strong class="rw-own__value" data-countup=${member.balance} data-from=${startVal}>${fmtPoints(startVal)}</strong>
            <span class="rw-own__unit">${t('rewards.pointsUnit')}</span>
          </p>
          <div class="rw-own__goal">${targetHtml}${progress}</div>
          <div class="rw-own__actions">
            ${/* „DEINE BUCHUNGEN", NICHT EIN DRITTES „VERLAUF" (R22 S9, Critique a2,
                 Persona Emma): Reiter, Seitenspalte und dieser Knopf hiessen
                 gleich, fuehrten aber an zwei Orte - der Knopf oeffnet nur die
                 eigenen Buchungen. */ nothing}
            <button class="btn btn--ghost rw-own__history" type="button" data-member=${member.id}>${t('rewards.ownLedger')}</button>
            ${canRedeem ? html`<button class="btn btn--primary rw-redeem-open" type="button" data-member=${member.id}>
              <i data-lucide="gift" aria-hidden="true"></i>${redeemVerb()}
            </button>` : nothing}
          </div>
        </div>
      </section>`;
}

// Eltern-Ersteinrichtung: drei Schritte an einem Ort, bis alle erledigt sind.
export function renderSetupHints(): Markup {
  // Drei Schritte, die alle etwas ANLEGEN. Eine Aufforderung einzurichten,
  // ohne einrichten zu duerfen, ist die leere Zusage aus #700.
  if (!isAdmin() || readOnly()) return nothing;
  const s = state.overview?.setup;
  if (!s) return nothing;
  const steps = [
    { done: s.participantCount > 0, label: t('rewards.setupStep1'), action: 'participants' },
    { done: s.pointedTaskCount > 0, label: t('rewards.setupStep2'), action: 'tasks' },
    { done: s.catalogCount > 0, label: t('rewards.setupStep3'), action: 'catalog' },
  ];
  if (steps.every((step) => step.done)) return nothing;
  const items = steps.map((step) => html`
    <li class="rw-setup-step${step.done ? ' rw-setup-step--done' : ''}">
      <i class="rw-setup-step__mark" data-lucide="${step.done ? 'check-circle-2' : 'circle'}" aria-hidden="true"></i>
      <span class="rw-setup-step__label">${step.label}</span>
      ${step.done ? nothing : html`<button class="rw-setup-step__go" type="button" data-setup=${step.action}>${t('rewards.setupGo')}</button>`}
    </li>`);
  return html`
    <section class="rw-section rw-setup" aria-labelledby="rw-setup-title">
      <h2 class="rw-section__title u-section-title" id="rw-setup-title">${t('rewards.setupTitle')}</h2>
      <ol class="rw-setup-list">${items}</ol>
    </section>`;
}

export function renderPendingPanel(): Markup {
  if (!state.redemptions.length) return nothing;
  const heading = isAdmin() ? t('rewards.pendingApprovals') : t('rewards.yourPending');
  /* EIN HINWEIS, KEINE SPERRE (#1607). Faellt der Saldo nach dem Stellen der
   * Anfrage unter null (die Aufgabe dahinter wurde wieder geoeffnet), bleibt
   * die Anfrage offen und die Entscheidung bei den Eltern - aber sie sollen
   * sie nicht blind treffen. Der Satz steht nur bei wem er zutrifft und nur
   * fuer die, die entscheiden; das Kind liest denselben Stand in seiner
   * eigenen Zeile darunter. */
  /* DER SALDO KOMMT MIT DER ANFRAGE (#1623). `overview.balances` fuehrt nur,
   * wer gerade teilnimmt; wer mit offener Anfrage ausgetragen wurde, fiel dort
   * heraus, `balanceOf()` sagte 0 und der Hinweis fehlte genau dann. Der
   * Rueckgriff bleibt fuer eine Antwort ohne das Feld (aelterer Server hinter
   * einer frischen Oberflaeche). */
  const belowZero = (r: Redemption) => {
    const bal = r.user_balance != null && Number.isFinite(Number(r.user_balance))
      ? Number(r.user_balance) : balanceOf(r.user_id);
    return isAdmin() && bal < 0
      ? html`<p class="rw-pending__meta">${t('rewards.pendingBalanceBelowZero', { points: fmtPoints(bal) })}</p>`
      : nothing;
  };
  /* EINE GELD-ANFRAGE STEHT IN DERSELBEN LISTE (#1734): Abhebung oder
   * Einzahlung, mit Betrag statt Punkten. Wer entscheidet, liest daneben das
   * Guthaben - die Freigabe ist der Moment, in dem das Bargeld den Besitzer
   * wechselt. */
  const title = (r: Redemption) => (isMoneyRequest(r)
    ? t(r.kind === 'deposit' ? 'rewards.money.ledgerDeposit' : 'rewards.money.ledgerWithdrawal')
    : `${r.reward_icon ? `${r.reward_icon} ` : ''}${r.reward_name}`);
  const amount = (r: Redemption) => (isMoneyRequest(r) ? fmtMoney(r.cost, r) : pointsLabel(r.cost));
  const moneyBalance = (r: Redemption) => (isMoneyRequest(r) && isAdmin() && r.user_balance != null
    ? html`<p class="rw-pending__meta">${t('rewards.money.title')}: ${fmtMoney(r.user_balance, r)}</p>`
    : nothing);
  const rows = state.redemptions.map((r) => html`
    <li class="rw-pending" data-redemption=${r.id}>
      ${avatar(r, 32)}
      <div class="rw-pending__text">
        <p class="rw-pending__title">${title(r)}</p>
        <p class="rw-pending__meta">${isAdmin() ? r.user_name : ''}${isAdmin() ? ' · ' : ''}${amount(r)} · ${dateText(r.created_at)}${requestNoteHtml(r.note)}</p>
        ${isMoneyRequest(r) ? moneyBalance(r) : belowZero(r)}
      </div>
      ${/* DIE LISTE BLEIBT, DIE KNOEPFE GEHEN. Dass eine Anfrage offen ist, ist
            eine Auskunft und gehoert auch dem, der sie nicht entscheiden darf -
            "Genehmigen"/"Ablehnen"/"Abbrechen" sind reine Handlungen. Der
            Behaelter geht MIT: `.rw-pending__actions` ist eine Flex-Box mit
            `gap`, und eine leere waere eine Spalte fuer nichts. */ nothing}
      ${readOnly() ? nothing : html`
      <div class="rw-pending__actions">
        ${isAdmin() ? html`
          ${/* EINE SICHTBARE HANDLUNG, NIE GEFUELLT (R24, G2-Belohnungen-P2-1, D10
                Zeilen-Endzone): zwei Anfragen trugen zwei gefuellte "Freigeben" -
                zwei Primaere in einer Ansicht, deren Primaer der FAB ist -, und
                "Ablehnen" stand als Ghost daneben. Freigeben ist die Zeilenhandlung
                (sekundaer), Ablehnen steht im Mehr-Knopf der Zeile; der Eintrag
                traegt `data-decide`, wireOverview() findet ihn wie den Knopf. */ nothing}
          <button class="btn btn--secondary btn--sm" type="button" data-decide="fulfill" data-id=${r.id}>${t('rewards.approve')}</button>
          ${foreign(rowMenuHtml({
            id: `rw-pending-menu-${r.id}`,
            label: t('common.moreActionsNamed', { name: isMoneyRequest(r) ? t(r.kind === 'deposit' ? 'rewards.money.ledgerDeposit' : 'rewards.money.ledgerWithdrawal') : r.reward_name }),
            items: [{ action: 'reject-redemption', icon: 'x', label: t('rewards.reject'), attrs: { 'data-decide': 'reject', 'data-id': r.id } }],
          }))}
        ` : html`
          <button class="btn btn--secondary btn--sm" type="button" data-decide="cancel" data-id=${r.id}>${t('common.cancel')}</button>
        `}
      </div>`}
    </li>`);
  /* DER KOPF STEHT AUF DEM GRUND, NICHT IM TRAEGER (Zeilenlisten-Regel), und
   * die Dringlichkeit steht als ZAHL daneben statt als Farbfeld darunter.
   * `.rw-pending-panel` war die vollflaechig getoente Karte der Seite: der
   * lauteste Kanal der App fuer die Aussage "eine Anfrage wartet", und sie
   * zwang den violetten Primaerknopf auf einen gruenen Grund. Der Zaehler ist
   * dasselbe Vokabular, das die Zeilengruppen schon fuehren. */
  return html`
    <section class="rw-section">
      <h2 class="rw-section__title u-section-title">${heading}<span class="list-group__count">${state.redemptions.length}</span></h2>
      <ul class="rw-pending-list rw-pending-panel">${rows}</ul>
    </section>`;
}

export function renderOverview(el: HTMLElement) {
  el.replaceChildren();
  const list = balances();
  if (!list.length) {
    /* EIN HAKEN FUER BEIDE KNOEPFE (#2210): der Menueeintrag im Kopf der
     * Punktestaende traegt `data-action="manage-participants"`, und genau das
     * bindet `wireOverview`. Hier stand nur eine eigene Klasse - der Knopf im
     * Leerzustand, der einzige Weg zur ersten Teilnehmenden, tat nichts. */
    const action = isAdmin() && !readOnly()
      ? { label: t('rewards.manageParticipants'), icon: 'user-plus', attrs: { 'data-action': 'manage-participants' } }
      : null;
    /* DAS ANFRAGEN-PANEL HAENGT NICHT AN DEN PUNKTESTAENDEN (#1623). Wird die
     * letzte Teilnehmende mit offener Anfrage ausgetragen, ist `balances` leer -
     * und die Anfrage trotzdem da. Ohne das Panel hier konnte niemand sie
     * sehen oder entscheiden. Es steht VOR dem Leerzustand: das Dringende
     * zuerst, wie in der gefuellten Uebersicht. Nur-lesen regelt das Panel
     * selbst (Liste bleibt, Knoepfe gehen). */
    draw(el,
      html`<div class="rewards-content__inner">${pageColumnsFrame({
        main: html`${renderPendingPanel()}${renderMoneySection()}${emptyState('trophy', t('rewards.emptyOverviewTitle'), isAdmin() ? t('rewards.emptyOverviewAdmin') : t('rewards.emptyOverviewMember'), action)}`,
        rail: renderRecentLedger(),
      })}</div>`, 'beforeend');
    wireOverview(el);
    icons(el);
    return;
  }
  // Der Bonus steht seit R23 als FAB auf diesem Reiter (updateRewardsFab,
  // vorher Abschnittsknopf hier, #1787). Im Kopf der Punktestaende bleibt das
  // "..." mit "Teilnehmende verwalten".
  // EINE HANDLUNG, EIN KNOPF (Critique R24, G2-Belohnungen-P3-3; DESIGN.md
  // D5, S5-F1): der Kopf trug ein "..." mit genau einem Eintrag, der Kopf
  // "Taschengeld" daneben seine Handlung als Kapsel mit Wort - zwei Formen
  // fuer dieselbe Frage auf einer Seite. Beide sind jetzt die Kapsel.
  const adminBar = isAdmin() && !readOnly() ? html`
          <button class="btn btn--secondary btn--sm" type="button" data-action="manage-participants"><i data-lucide="users-round" aria-hidden="true"></i>${t('rewards.manageParticipants')}</button>` : nothing;
  // Anfragen und Punktestaende links, die letzten Buchungen ab der
  // Split-Schwelle rechts daneben (mobil darunter) - `.page-columns`.
  /* DEINE PUNKTE ZUERST (R19, Critique 2026-10-16, Persona Emma, 8): ihre 30
   * Punkte standen als zweite Zeile unter Leos 60, an der Faltkante, unter
   * Anfrage und Taschengeld. Wer selbst sammelt und kein Elternteil ist (und
   * nicht am Wandtablett handelt), sieht oben die eigene Karte: Stand, Weg
   * zur naechsten Praemie, Anfragen. Die Punktestaende darunter nennen nur
   * noch die anderen. */
  const me = state.overview?.me;
  const own = !isAdmin() && !actingAsDisplay() ? list.find((m) => m.id === me) : null;
  const others = own ? list.filter((m) => m.id !== me) : list;
  const ownSection = own ? renderOwnCard(own) : nothing;
  draw(el, html`
    <div class="rewards-content__inner">
      ${pageColumnsFrame({
        main: html`
      ${ownSection}
      ${renderSetupHints()}
      ${renderPendingPanel()}
      ${renderMoneySection()}
      ${others.length ? html`<section class="rw-section">
        <div class="rw-section__head">
          <h2 class="rw-section__title u-section-title">${t('rewards.standings')}</h2>
          ${adminBar}
        </div>
        <ul class="row-carrier rw-standings">${others.map(renderStandingRow)}</ul>
      </section>` : nothing}`,
        rail: renderRecentLedger(),
      })}
    </div>`, 'beforeend');
  wireOverview(el);
  icons(el);
  runCountUps(el);
}

function wireOverview(el: HTMLElement) {
  installPopoverMenus(el);
  el.querySelector('.rw-section__more')?.addEventListener('click', openLedgerRoute);
  el.querySelector('[data-action="manage-participants"]')?.addEventListener('click', openParticipantsModal);
  el.querySelectorAll<HTMLElement>('.rw-redeem-open').forEach((btn) => {
    btn.addEventListener('click', () => openRedeemModal(Number(btn.dataset.member)));
  });
  el.querySelectorAll<HTMLElement>('[data-decide]').forEach((btn) => {
    btn.addEventListener('click', () => decideRedemption(Number(btn.dataset.id), btn.dataset.decide, btn));
  });
  el.querySelectorAll<HTMLElement>('.rw-standing__id, .rw-own__history').forEach((btn) => {
    btn.addEventListener('click', () => openMemberDetail(Number(btn.dataset.member)));
  });
  el.querySelectorAll<HTMLElement>('[data-setup]').forEach((btn) => {
    btn.addEventListener('click', () => handleSetupStep(btn.dataset.setup));
  });
  wireMoney(el);
}

export function handleSetupStep(action: string | undefined) {
  if (action === 'participants') openParticipantsModal();
  else if (action === 'tasks') location.href = '/tasks';
  // `data-tab-id` ist das Attribut der Reiter (tabButton); hier stand
  // `data-rw-tab`, das es nie gab - der Schritt „Praemien anlegen" tat nichts.
  else if (action === 'catalog') document.querySelector<HTMLElement>('.rewards-tabs [data-tab-id="catalog"]')?.click();
}
