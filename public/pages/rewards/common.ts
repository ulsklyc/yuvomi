/**
 * Small shared pieces of the page: who may do what, points and avatars, toasts, the error sentence, the count-up.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { safeUrl } from '/utils/safe-url.ts';
import { showToast } from '/utils/toast-show.ts';
import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t, getNumberFormat } from '/i18n.js';
import { initials } from '/utils/initials.ts';
import { getReadableTextColor, AVATAR_FALLBACK_COLOR } from '/utils/color.ts';
import { emptyStateHTML } from '/utils/empty-state.ts';
import { draw, foreign, lazyImage } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { isNavModuleReadOnly } from '/permissions.ts';
import { goalTiles, isRedeemable, rewardGoal } from '/utils/reward-goal.ts';
import { errorSentence, isAlreadyDeleted } from '/utils/friendly-error.ts';
import { state, rewardsHooks } from './state.ts';
import { rewardTiles } from '/utils/reward-tiles.ts';
import type { ApiErrorLike, AvatarFields, EmptyStateAction, RewardItem, RewardMember } from './types.ts';

function prefersReducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/* DER SATZ DER APP, NIE DER DES SERVERS (#1909). Bis dahin zeigte fast jeder
 * Fehler hier `err.message` - den englischen Text des Servers ("Insufficient
 * points.") oder den des Browsers. Jetzt nennt der Server den Fall
 * (`reason`), und der Satz kommt aus der App.
 *
 * Die Gruende des Taschengelds sind aelter als die Regel mit dem Modulpraefix
 * und Teil der API; nur diese Seite liest sie, deshalb stehen ihre Saetze hier
 * und nicht in utils/friendly-error.ts (`account_deactivated` schickt auch die
 * Kontoverwaltung, mit anderem Sinn). Alles mit Praefix (`rewards_...`) und
 * jede Absage (403) laufen ueber errorSentence. */
const MONEY_REASON_KEYS = new Map<string | undefined, string>([
  ['out_of_stock', 'rewards.soldOutHint'],
  ['insufficient_funds', 'rewards.money.insufficient'],
  ['money_account_not_empty', 'rewards.money.accountNotEmpty'],
  ['account_deactivated', 'rewards.money.errorAccountDeactivated'],
  ['balance_too_large', 'rewards.money.errorBalanceTooLarge'],
  ['money_account_exists', 'rewards.money.errorAccountExists'],
  ['no_money_account', 'rewards.money.errorNoAccount'],
  ['currency_mismatch', 'rewards.money.errorCurrencyChanged'],
]);

export function rewardsErrorSentence(error: unknown, fallbackKey = 'common.errorGeneric') {
  const err = error as ApiErrorLike | null | undefined;
  const status = err?.status ?? err?.response?.status;
  const key = status !== 403 && status !== 0 ? MONEY_REASON_KEYS.get(err?.data?.reason) : undefined;
  return key ? t(key) : errorSentence(err, fallbackKey);
}

/** Loeschen, das schon erledigt ist, ist kein Fehler: `reason` nennt, was hier geloescht werden sollte. */
export async function deleteUnlessGone(path: string, reason: string) {
  try {
    await api.delete(path);
  } catch (err) {
    if (!isAlreadyDeleted(err, reason)) throw err;
  }
}

/** Kurzer Status-Toast (nutzt das globale, per role="alert" angekündigte System). */
export function toast(message: string, type: 'success' | 'danger' | 'default' | 'info' | 'warning' = 'success') {
  showToast(message, type);
}

/** Zahl von→zu hochzählen; bei reduced-motion sofort setzen. */
function animateCount(el: HTMLElement, from: number, to: number) {
  if (from === to) { el.textContent = fmtPoints(to); return; }
  if (prefersReducedMotion()) { el.textContent = fmtPoints(to); return; }
  const start = performance.now();
  const dur = Math.min(900, 250 + Math.abs(to - from) * 6);
  el.classList.add('rw-countup--active');
  function frame(now: number) {
    const p = Math.min(1, (now - start) / dur);
    const eased = 1 - (1 - p) ** 3; // ease-out-cubic
    el.textContent = fmtPoints(Math.round(from + (to - from) * eased));
    if (p < 1) requestAnimationFrame(frame);
    else el.classList.remove('rw-countup--active');
  }
  requestAnimationFrame(frame);
}

export function runCountUps(scope: ParentNode) {
  scope.querySelectorAll<HTMLElement>('[data-countup]').forEach((el) => {
    const to = Number(el.dataset.countup);
    const from = Number(el.dataset.from);
    if (Number.isFinite(from) && Number.isFinite(to)) animateCount(el, from, to);
  });
}

// --------------------------------------------------------
// Formatierung & kleine Bausteine
// --------------------------------------------------------

export function isAdmin() {
  return state.user?.role === 'admin';
}

/**
 * Handelt gerade ein Wandtablett (#1209)?
 *
 * Die Einloese-Knoepfe dieser Seite haengen an einem IDENTITAETS-Gate: „bin ich
 * das, oder bin ich Elternteil". Am Display trifft weder das eine noch das
 * andere zu - das Konto ist kein Mitglied, nimmt an Belohnungen nicht teil und
 * steht in keiner Liste. Ohne eine eigene Antwort verschwaende die Seite dort
 * jeden Knopf, obwohl der Server die Handlung erlaubt.
 */
export function actingAsDisplay() {
  return state.user?.access_scope === 'display';
}

/**
 * Darf an diesem Tablett fuer diese Person eingeloest werden?
 *
 * DIE ANTWORT KOMMT VOM SERVER, nicht aus einer zweiten Regel hier.
 * `/displays/people` liefert `can_redeem` aus derselben Rechteaufloesung, die
 * auch die Absage der Route stellt - eine eigene Bedingung an dieser Stelle
 * waere die zweite Wahrheit, und sie liefe genau dann auseinander, wenn jemand
 * die Rechte aendert.
 */
export function displayMayRedeemFor(memberId: number) {
  return (state.displayPeople ?? []).some((p) => p.id === memberId && p.can_redeem);
}

/**
 * Darf dieser Nutzer in Belohnungen schreiben? (#467)
 *
 * Nicht dasselbe wie `isAdmin()`: das trennt Eltern von Kindern (wer darf
 * freigeben, wer darf nur anfragen), dies trennt Schreiben von Lesen. Beide
 * gelten nebeneinander - ein Elternteil mit `rewards: read` sieht die offenen
 * Anfragen, entscheidet sie aber nicht.
 *
 * EIN DISPLAY FAELLT HIER EBENFALLS AUF `true`, und das ist richtig: seine
 * Scope-Liste ist `rewards:read` (server/display-scopes.js), und alles auf
 * dieser Seite ausser dem Einloesen ist ihm verwehrt. Die EINE Ausnahme traegt
 * der Server als benannte Schreibroute (`DISPLAY_WRITE_ROUTES`), und in der
 * Oberflaeche traegt sie `displayMayRedeemFor()` - deshalb fragt jede
 * Einloese-Stelle ZUERST `actingAsDisplay()` und erst im anderen Zweig hier.
 * Eine Ausnahme ohne diese Reihenfolge haette dem Tablett genau die zwei
 * Handlungen genommen, fuer die es aufgehaengt wurde.
 *
 * DAS EINLOESEN DER EIGENEN PUNKTE FAELLT FUER EINEN MENSCHEN MIT. Es liegt
 * nahe, es wie die eigene Erinnerungsvorlaufzeit im Schichtplan zu behandeln
 * (S-12) und stehen zu lassen - aber dort senkt der Server das noetige Niveau
 * ausdruecklich (sessionModuleAccessRequirement), und fuer
 * `/rewards/redemptions` tut er das nur fuer ein gekoppeltes Geraet. Ein
 * Knopf, der das nicht weiss, ist die teurere Auskunft.
 *
 * Selbes Muster wie readOnly() in public/pages/waste.js und schedule.js.
 */
export function readOnly() {
  return isNavModuleReadOnly('rewards');
}

export function fmtPoints(n: number | null | undefined) {
  return getNumberFormat().format(Number(n || 0));
}

export function pointsLabel(n: number | null | undefined) {
  return `${fmtPoints(n)} ${t('rewards.pointsUnit')}`;
}

export function avatar(member: AvatarFields | null | undefined, size = 40): Markup {
  const dim = `width:${size}px;height:${size}px`;
  if (member?.avatar_data || member?.user_avatar) {
    const src = member.avatar_data || member.user_avatar;
    return html`<span class="rw-avatar" style="${dim}">${lazyImage(src!)}</span>`;
  }
  // Nutzerfarben kommen aus der DB und können beliebig hell sein: fest weißer
  // Text erreichte auf hellen Tönen nur 2.8:1 (gemessen: Orange #F97316).
  // getReadableTextColor wählt den kontraststärkeren Ton — dasselbe Muster wie
  // in dashboard.js, calendar.js, notes.js und user-multi-select.ts.
  const color = member?.avatar_color || member?.user_color || AVATAR_FALLBACK_COLOR;
  const name = member?.display_name || member?.user_name || '';
  // Die Initialen als Zeichnung (`data-initials` + `::before`, rewards.css),
  // nicht als Text (R20): der Avatar steht in Knoepfen, deren Name „Emma
  // Johnson, 25,00 €" lautet - ein Textknoten „EJ" waere Teil ihres sichtbaren
  // Etiketts, das der Name nicht enthaelt (WCAG 2.5.3). Wie das Bild daneben
  // (alt="") ist er fuer Hilfstechnik Dekor.
  return html`<span class="rw-avatar rw-avatar--initials" aria-hidden="true" data-initials="${initials(name, '?')}" style="${dim};--rw-avatar-bg:${color};color:${getReadableTextColor(color)}"></span>`;
}

/**
 * Leerzustand der Belohnungen. `action` ist hier ein Objekt der geteilten
 * Grammatik ({ label, icon, className }), kein fertiges Button-Markup mehr:
 * frei mitgegebenes HTML war die Luecke, durch die der CTA an der Reihenfolge
 * und am Tonwert des Renderers vorbeikam.
 */
export function emptyState(icon: string, title: string, body: string, action: EmptyStateAction | null = null) {
  return foreign(emptyStateHTML({ icon, title, description: body, action: action ?? undefined }));
}

/** The body of a dialog drawn by lit (openModal `mount`): the markup is built before the dialog opens. */
export function dialogBody(markup: Markup) {
  return (body: HTMLElement) => draw(body, markup);
}

export function icons(scope: ParentNode) {
  if (window.lucide) window.lucide.createIcons({ el: scope });
}

// --------------------------------------------------------
// Datenladen
// --------------------------------------------------------

export function balances(): RewardMember[] {
  return state.overview?.balances || [];
}

export function balanceOf(userId: number) {
  return balances().find((b) => b.id === userId)?.balance ?? 0;
}

// --------------------------------------------------------
// Shell + Tabs
// --------------------------------------------------------

export function content() {
  return document.getElementById('rewards-content');
}

/* EINE KANTE FUER ALLE DREI REITER (Critique R16, 2026-10-05). Der Kopf
 * folgte hier dem Reiter (`--wide` nur im Katalog): die angedockte Pille stand
 * im Katalog bei 1408 und im Verlauf bei 972 (1440er Fenster), sie sprang beim
 * Reiterwechsel um 431px. Die Seite fuehrt jetzt das breite Mass (`dashboard`),
 * der Kopf endet in jedem Reiter an der Modulkante, und Uebersicht und Verlauf
 * fuellen die Flaeche mit einer Seitenspalte (`.page-columns`, layout.css)
 * statt den Kopf zu sich zu ziehen. */

// Vergriffen-Regel und Zielwahl stehen in /utils/reward-goal.ts - das
// Dashboard-Widget zeichnet denselben Balken und darf kein anderes Ziel nennen.
export function nextRewardHint(member: { balance: number; goal_id?: number | null }): { pct: number; label: string; chosen: boolean; tiles: { total: number; filled: number } | null } | null {
  // EIN MINUS STEHT NIE OHNE SATZ DA (#1607). Der Saldo kann unter null
  // fallen, wenn eine Aufgabe wieder geoeffnet wird, deren Punkte schon in
  // einer Praemie stecken. "Noch 110 bis Kinoabend" waere dann zwar richtig
  // gerechnet, erklaerte aber die Zahl daneben nicht. Der Satz sagt, was sie
  // bedeutet und dass sie von selbst wieder verschwindet - auch ohne Katalog,
  // deshalb steht er vor der Zielsuche. Der Balken bleibt bei 0.
  if (Number(member.balance) < 0) return { pct: 0, label: t('rewards.balanceBelowZero'), chosen: false, tiles: null };
  const goal = rewardGoal(member.balance, state.catalog, member.goal_id);
  if (!goal) return null;
  const chosen = goal.chosen === true;
  const tiles = goalTiles(member.balance, goal);
  const reward = goal.target ? (goal.target as RewardItem).name : '';
  if (goal.reached) return { pct: 100, label: chosen ? t('rewards.goalReady', { reward }) : t('rewards.canRedeemNow'), chosen, tiles };
  return { pct: goal.pct, label: t('rewards.remainingToReward', { points: fmtPoints(goal.missing), reward }), chosen, tiles };
}

/** The address of a stored reward picture; lists carry only the id (#1755). */
export const rewardPictureUrl = (id: number) => `/api/v1/rewards/pictures/${id}`;

/**
 * The picture where the symbol would stand, the symbol behind it for a picture
 * that does not load. Decorative: the name of the reward stands next to it.
 * Without a picture this is the symbol alone, unchanged.
 */
export function withPicture(pictureId: number | null | undefined, symbol: unknown): unknown {
  if (!pictureId) return symbol;
  return html`<img class="rw-picture" src=${safeUrl(rewardPictureUrl(pictureId))} alt=""
      @load=${(e: Event) => { (e.target as HTMLImageElement).hidden = false; }}
      @error=${(e: Event) => { (e.target as HTMLImageElement).hidden = true; }}><span class="rw-picture__fallback">${symbol}</span>`;
}

/** The bar of one member: counting tiles for a small chosen goal (#1359), else the bar. */
export function goalBar(hint: NonNullable<ReturnType<typeof nextRewardHint>>, extraClass = ''): Markup {
  const name = t(hint.chosen ? 'rewards.goalProgressLabel' : 'rewards.progressLabel');
  if (hint.tiles) return rewardTiles(hint.tiles, name, hint.label);
  // DER BALKEN IST EIN PROGRESSBAR (Critique 2026-08-10). aria-valuetext traegt
  // dieselbe Zeile wie der Text darunter, damit die Ansage "noch 15 bis ..."
  // lautet und nicht "62 Prozent".
  return html`<div class="rw-progress__track${extraClass}" role="progressbar"
       aria-label="${name}"
       aria-valuenow="${Math.round(Math.max(0, Math.min(100, hint.pct)))}"
       aria-valuemin="0" aria-valuemax="100"
       aria-valuetext="${hint.label}"><div class="rw-progress__fill" style="--rw-progress:${Math.max(0, Math.min(1, hint.pct / 100))}"></div></div>`;
}

/** May the viewer choose this member's goal (#1359): the own one or, as a parent, anybody's. */
function mayChooseGoal(memberId: number) {
  return !actingAsDisplay() && !readOnly() && (isAdmin() || memberId === state.overview?.me);
}

/** Choices not stored yet, per member; `goalWriting` has the members whose choices are on their way. */
const goalWanted = new Map<number, number | null>();
const goalWriting = new Set<number>();

/**
 * The chooser of the reward a member saves for; `nothing` where it may not or cannot be chosen.
 * `place` keeps the id apart: the dialog opens over the card of the same member.
 */
export function goalPicker(member: RewardMember, place: 'card' | 'dialog' = 'card'): Markup {
  const options = (state.catalog || []).filter(isRedeemable) as RewardItem[];
  if (!mayChooseGoal(member.id) || !options.length) return nothing;
  const wanted = goalWanted.has(member.id) ? goalWanted.get(member.id) : member.goal_id;
  // A sold-out or deactivated goal is not offered: the bar is back on the automatic rule, and the field says so.
  const chosen = options.some((o) => o.id === wanted) ? wanted : null;
  const id = `rw-goal-${place}-${member.id}`;
  return html`
    <div class="rw-goal-picker">
      <label class="rw-goal-picker__label" for=${id}>${t('rewards.goalSelectLabel')}</label>
      <select class="form-input rw-goal-picker__select" id=${id} data-goal-for=${member.id} data-dirty-ignore>
        <option value="" ?selected=${chosen === null}>${t('rewards.goalAutomatic')}</option>
        ${options.map((o) => html`<option value=${o.id} ?selected=${o.id === chosen}>${o.icon ? `${o.icon} ` : ''}${o.name} (${pointsLabel(o.cost)})</option>`)}
      </select>
    </div>`;
}

/** What a place shows besides the field itself (the line above it in the dialog). */
const goalShown = new WeakMap<HTMLSelectElement, (goalId: number | null) => void>();

/**
 * Every field of this member shows what is stored: the card and the dialog over it
 * can both be on the page, and the redraw of the tab reaches only the card.
 */
function syncGoalPickers(memberId: number) {
  const stored = balances().find((b) => b.id === memberId)?.goal_id ?? null;
  document.querySelectorAll<HTMLSelectElement>(`select[data-goal-for="${memberId}"]`).forEach((select) => {
    // A sold-out goal is no option: the field then says "automatic", as goalPicker() does.
    select.value = stored !== null && [...select.options].some((o) => o.value === String(stored)) ? String(stored) : '';
    goalShown.get(select)?.(stored);
  });
}

/**
 * Stores a choice made in any goalPicker() under `root` and redraws the tab; `shown`
 * hears what is stored, whichever field the choice came from.
 *
 * One write at a time per member: arrow keys on a closed select fire a `change` per
 * step, and of two writes under way the older one could arrive last. A choice made
 * meanwhile waits, and only the latest one is sent.
 */
export function wireGoalPickers(root: ParentNode, shown: (goalId: number | null) => void = () => {}) {
  root.querySelectorAll<HTMLSelectElement>('select[data-goal-for]').forEach((select) => {
    const memberId = Number(select.dataset.goalFor);
    goalShown.set(select, shown);
    select.addEventListener('change', async () => {
      goalWanted.set(memberId, select.value ? Number(select.value) : null);
      if (goalWriting.has(memberId)) return;
      goalWriting.add(memberId);
      try {
        while (goalWanted.has(memberId)) {
          const goalId = goalWanted.get(memberId) ?? null;
          goalWanted.delete(memberId);
          try {
            await api.put(`/rewards/participants/${memberId}/goal`, { catalog_id: goalId });
            const member = balances().find((b) => b.id === memberId);
            if (member) member.goal_id = goalId;
          } catch (err) {
            toast(rewardsErrorSentence(err), 'danger');
          }
          if (goalWanted.has(memberId)) continue;
          const active = document.activeElement as HTMLElement | null;
          const focused = active?.dataset?.goalFor === String(memberId) ? active.id : '';
          await rewardsHooks.refreshActiveTab();
          if (focused && document.activeElement?.id !== focused) document.getElementById(focused)?.focus({ preventScroll: true });
          if (!goalWanted.has(memberId)) syncGoalPickers(memberId);
        }
      } finally {
        goalWriting.delete(memberId);
      }
    });
  });
}

// Label für die einlöse-auslösende Aktion: Nicht-Admins stellen eine Anfrage
// (Eltern-Freigabe nötig), Admins lösen direkt ein.
export function redeemVerb() {
  return isAdmin() ? t('rewards.redeem') : t('rewards.request');
}

export function enrolledMembers() {
  return balances();
}
