import { html, nothing } from 'lit-html';
import { navModuleAccess } from '/permissions.ts';
import { t } from '/i18n.js';
import { AVATAR_FALLBACK_COLOR, getReadableTextColor } from '/utils/color.ts';
import { sortMembers } from '/utils/member-order.ts';
import { dateText } from '/utils/date-format.ts';
import { initials } from '/utils/initials.ts';
import { todayKey as householdToday, addLocalDays } from '/shared/date.ts';
import { zonedDateKey } from '/shared/timezone.ts';
import { goalTiles, rewardGoal } from '/utils/reward-goal.ts';
import { rewardTiles } from '/utils/reward-tiles.ts';
import { formatPoints } from '../format.ts';
import { TILE_PARTS, fillMore, fillRows, tileSpan } from '../tile-grid.ts';
import { emptyRouteAction, widgetEmpty, widgetHeader, widgetRows } from '../tile-parts.ts';
import { lazyImage } from '../markup.ts';
import type { Member } from './family.ts';

interface RewardCatalogItem {
  id?: number;
  name: string;
  cost: number;
  is_active?: number;
  remaining?: number | null;
}

/** The result of rewardGoal(): the sentence about the goal or the next reward. */
interface RewardGoal {
  chosen?: boolean;
  reached: boolean;
  pct: number;
  missing: number;
  target: RewardCatalogItem;
}

/** rewardGoal() as it behaves: it reads a missing catalog as empty (its JSDoc asks for an array). */
type RewardGoalRule = (balance: number, catalog: RewardCatalogItem[] | undefined, goalId?: number | null) => RewardGoal | null;

interface RewardMember extends Member {
  balance: number;
  goal_id?: number | null;
}

interface RewardLedgerRow {
  delta: number | string;
  reason?: string | null;
  type: string;
  created_at: string;
}

export interface RewardsData {
  view?: string;
  me?: number;
  standings?: RewardMember[];
  recent?: RewardLedgerRow[];
  pending?: number | null;
  moneyPending?: number | null;
  catalog?: RewardCatalogItem[];
}

interface TileSpans {
  cols: number;
  rows: number;
}

function sizeSpans(size: string): TileSpans {
  const [cols, rows] = String(size ?? '1x2').split('x').map(Number);
  return { cols: cols || 1, rows: rows || 1 };
}

/** Der Satz zur naechsten Praemie - fuer Balken und Kennzahlkachel derselbe. */
export function rewardGoalLabel(balance: number, catalog: RewardCatalogItem[] | undefined, goalId: number | null = null) {
  const goal = (rewardGoal as RewardGoalRule)(balance, catalog, goalId);
  // Ein Minus steht nie ohne Satz da (#1607) - derselbe Satz und dieselbe
  // Reihenfolge wie nextRewardHint() auf der Belohnungsseite.
  if (Number(balance) < 0) return t('rewards.balanceBelowZero');
  if (!goal) return t('rewards.noRewardsYet');
  if (goal.reached) return goal.chosen ? t('rewards.goalReady', { reward: goal.target.name }) : t('rewards.canRedeemNow');
  return t('rewards.remainingToReward', { points: formatPoints(goal.missing), reward: goal.target.name });
}

/**
 * Balken plus Satz zur naechsten Praemie. Die Ansage traegt den Satz
 * (`aria-valuetext`), nicht die Prozentzahl - "noch 15 bis Kinoabend" ist die
 * Aussage, 75 % ist nur ihre Ableitung. Ohne einloesbare Praemie gibt es
 * keinen Balken: er behauptete einen Weg, den niemand angelegt hat.
 *
 * `compact` laesst den sichtbaren Satz weg und behaelt die Ansage: auf einer
 * Kachel, die eine Rasterzeile hoch ist, trug die Eltern-Sicht mit Satz 259px
 * gegen 183px der Nachbarkachel und dehnte deren Zeile mit (gemessen 1440px).
 * Wer den Satz lesen will, zieht die Kachel auf 1x2 - dort steht er.
 *
 * AUSNAHME: DAS MINUS (#1623). Eine negative Zahl neben einem leeren Balken
 * erklaert sich nicht, und der Satz stand nur in der Ansage. Kompakt steht
 * deshalb eine Kurzform (`.rewards-goal__label--compact`, hoechstens zwei
 * Zeilen), und sie steht AN STELLE des Balkens: der ist bei null leer und
 * sagt sichtbar nichts, kostete mit der Zeile zusammen aber 23px je Mitglied
 * (so 9px). Er bleibt per `.sr-only` im DOM - die Ansage behaelt Rolle, Wert
 * und den ganzen Satz. Ueber null und auf der hohen Kachel aendert sich nichts.
 */
function rewardGoalHTML(member: RewardMember, catalog: RewardCatalogItem[] | undefined, who = '', { compact = false }: { compact?: boolean } = {}) {
  const { balance, goal_id: goalId } = member;
  const goal = (rewardGoal as RewardGoalRule)(balance, catalog, goalId);
  const label = rewardGoalLabel(balance, catalog, goalId);
  if (!goal) return html`<p class="rewards-goal__label rewards-goal__label--muted">${label}</p>`;
  const barName = t(goal.chosen ? 'rewards.goalProgressLabel' : 'rewards.progressLabel');
  const name = who ? `${barName}: ${who}` : barName;
  const tiles = goalTiles(balance, goal as Parameters<typeof goalTiles>[1]);
  const belowZero = compact && Number(balance) < 0;
  const compactHint = belowZero
    ? html`<p class="rewards-goal__label rewards-goal__label--compact" aria-hidden="true">${t('rewards.balanceBelowZeroShort')}</p>`
    : nothing;
  const bar = tiles ? rewardTiles(tiles, name, label) : html`
    <div class="rewards-goal__track${belowZero ? ' sr-only' : ''}" role="progressbar" aria-label="${name}"
         aria-valuenow="${goal.pct}" aria-valuemin="0" aria-valuemax="100"
         aria-valuetext="${label}"><span class="rewards-goal__fill" style="--rewards-progress:${goal.pct / 100}"></span></div>`;
  return html`
    ${bar}
    ${compact ? compactHint : html`<p class="rewards-goal__label" aria-hidden="true">${label}</p>`}`;
}

function rewardAvatarHTML(m: Member) {
  const color = m.avatar_color || AVATAR_FALLBACK_COLOR;
  const inner = m.avatar_data
    ? lazyImage(m.avatar_data)
    : initials(m.display_name);
  return html`<span class="list-row__lead rewards-member__avatar" aria-hidden="true" style="background:${color};color:${getReadableTextColor(color)}">${inner}</span>`;
}

/* DIE FREIGABE IST EINE ZEILE, KEINE KAPSEL (DW-P3-6). "2 zu bestaetigen"
 * stand als 44px-Mulde ueber die volle Breite und las sich wie ein
 * abgeschalteter Knopf; DESIGN.md sagt seit R10: ein getoentes Well ist die
 * Form der Handlungsaufforderung, nicht der Auskunft - und ein Knopf, der wie
 * ausgegraut aussieht, ist keins von beidem. Jetzt steht sie im Zeilengeruest
 * der Kachel: Zeichen vorn, der Satz als Titel, der Druck auf der ganzen
 * Zeile, der Pfeil sagt "fuehrt weiter". */
function rewardsFooterHTML(text: string) {
  return html`<a class="list-row rewards-widget__footer" href="/rewards" data-route="/rewards">
      <span class="list-row__lead rewards-widget__footer-icon" aria-hidden="true"><i data-lucide="clock"></i></span>
      <span class="list-row__main"><span class="list-row__name">${text}</span></span>
      <i data-lucide="chevron-right" class="rewards-widget__footer-chevron" aria-hidden="true"></i>
    </a>`;
}

/**
 * Wann eine Gutschrift kam - rueckwaerts gelesen. `relativeDateLabel` schaut
 * nach vorn (heute, morgen) und schrieb fuer vorgestern "21.09.2026": in einer
 * Zeile, die ohnehin nur die letzten Tage traegt, ist das Jahr Laerm. Es steht
 * nur, wenn es ein anderes ist.
 */
export function earnedWhenLabel(value: string) {
  const day = zonedDateKey(value);
  if (!day) return '';
  const today = householdToday();
  if (day === today) return t('common.today');
  if (day === addLocalDays(today, -1)) return t('common.yesterday');
  return dateText(value);
}

/* Wie viele juengste Punkte die eigene Sicht in ihrer Groesse zeigt: die kleine
 * Kachel traegt nur den Weg zum Ziel - mit einer Verlaufszeile und dem
 * Anfrage-Chip stand sie bei 275px gegen 183px der Nachbarn (gemessen 1440px).
 * Breit steht der Verlauf daneben, hoch darunter. */
function rewardsRecentCap(spans: TileSpans) {
  return spans.rows >= 2 ? 3 : spans.cols >= 2 ? 2 : 0;
}

/* Die Zusatzzeilen der Belohnungskachel (U14): die juengsten Punkte, die die
 * eigene Sicht geladen, aber in ihrer Groesse nicht zeigt, bzw. die Mitglieder
 * hinter dem Deckel der Familiensicht. */
function rewardsFillRows(r: RewardsData, own: RewardMember | undefined, members: RewardMember[], spans: TileSpans) {
  if (!members.length) return 0;
  if (own && members.length === 1) return fillRows((Array.isArray(r.recent) ? r.recent : []).length, rewardsRecentCap(spans));
  return fillRows(members.length, spans.rows >= 2 ? REWARD_MEMBERS_TALL : REWARD_MEMBERS_SHORT);
}

function renderRewardsSelf(me: RewardMember, rewards: RewardsData, spans: TileSpans, fill = 0) {
  // HOEHE WIRD INHALT (U14, vorher R22 S10 als eigene CSS-Fuell-Liste): was
  // die Packung der Kachel an Hoehe zuteilt, fuellen weitere juengste Punkte -
  // in der kleinen Kachel samt Ueberschrift, die dann mit der ersten Zeile kommt.
  const recentCap = rewardsRecentCap(spans);
  const recent = (Array.isArray(rewards.recent) ? rewards.recent : []).slice(0, recentCap + fill);
  const recentHTML = recent.length ? html`
      <div class="rewards-self__recent" ?data-fill-group=${recentCap === 0}>
        <p class="rewards-self__recent-title" aria-hidden="true">${t('dashboard.rewardsRecent')}</p>
        <ul class="rewards-recent" aria-label="${t('dashboard.rewardsRecent')}">
          ${recent.map((row, index) => html`
            <li class="rewards-recent__row" ?data-fill-row=${index >= recentCap}>
              <span class="rewards-recent__delta">+${formatPoints(row.delta)}</span>
              <span class="rewards-recent__reason">${row.reason || t(`rewards.ledgerType.${row.type}`)}</span>
              <span class="rewards-recent__when">${earnedWhenLabel(row.created_at)}</span>
            </li>`)}
        </ul>
      </div>` : nothing;
  // Praemien- und Geld-Anfragen (#1734) zusammen: der Server fuehrt sie
  // getrennt, die Kachel sagt, wie viele warten.
  const pending = (Number(rewards.pending) || 0) + (Number(rewards.moneyPending) || 0);
  return html`
    <div class="widget__body rewards-widget rewards-widget--self">
      <div class="rewards-self">
        <div class="rewards-self__goal">
          <p class="rewards-self__points">${t('dashboard.metricPoints', { count: Number(me.balance) || 0 })}</p>
          ${rewardGoalHTML(me, rewards.catalog)}
        </div>
        ${recentHTML}
      </div>
      ${pending > 0 ? rewardsFooterHTML(t('dashboard.rewardsOwnPending', { count: pending })) : nothing}
    </div>`;
}

function renderRewardsFamily(members: RewardMember[], rewards: RewardsData, spans: TileSpans, fill = 0) {
  // In der Haushaltsreihenfolge (#1644), nicht nach Punkten: eine Reihenfolge
  // nach Stand WAERE die Rangliste, nur ohne Ziffern. Der Server liefert die
  // Liste schon so; sortiert wird hier trotzdem, weil die Zusage dieser Kachel
  // ("nie nach Stand") nicht an der Abfrage einer anderen Datei haengen soll.
  const sorted = sortMembers(members);
  const cap = spans.rows >= 2 ? REWARD_MEMBERS_TALL : REWARD_MEMBERS_SHORT;
  const shown = sorted.slice(0, cap + fill);
  const rows = shown.map((m: RewardMember, index) => html`
      <li class="list-row rewards-member" ?data-fill-row=${index >= cap}>
        ${rewardAvatarHTML(m)}
        <span class="list-row__main rewards-member__body">
          <span class="list-row__name rewards-member__name">${m.display_name}</span>
          ${rewardGoalHTML(m, rewards.catalog, m.display_name, { compact: spans.rows < 2 })}
        </span>
        <span class="list-row__end rewards-member__points">${t('dashboard.metricPoints', { count: Number(m.balance) || 0 })}</span>
      </li>`);
  const more = sorted.length - Math.min(shown.length, cap);
  const pending = rewards.view === 'approver' ? (Number(rewards.pending) || 0) + (Number(rewards.moneyPending) || 0) : 0;
  return html`
    <div class="widget__body widget__body--rows rewards-widget">
      ${widgetRows(rows, { tag: 'ul', className: 'rewards-widget__members' })}
      ${more > 0 ? html`<p class="rewards-widget__more" ${fillMore(fill, more, 'dashboard.shoppingMore')}>${t('dashboard.shoppingMore', { count: more })}</p>` : nothing}
      ${pending > 0 ? rewardsFooterHTML(t('dashboard.rewardsPending', { count: pending })) : nothing}
    </div>`;
}

export function renderRewardsWidget(rewards: RewardsData | null | undefined, size: string) {
  const r: RewardsData = rewards ?? ({} as RewardsData);
  const standings = Array.isArray(r.standings) ? r.standings : [];
  const own = standings.find((m) => m.id === r.me);
  // Das Kind sieht NUR sich, auch wenn eine Antwort mehr mitbraechte.
  const members = r.view === 'self' ? (own ? [own] : []) : standings;
  const header = widgetHeader('rewards', t('nav.rewards'), null, '/rewards');
  const fill = rewardsFillRows(r, own, members, sizeSpans(size));
  const span = tileSpan((sz: string, k = 0) => rewardsTileModel(r, own, members, sizeSpans(sz), k), size, fill);

  if (!members.length) {
    // Praemien anlegen ist Elternsache: einem Kind einen Knopf zu zeigen, der
    // in eine Seite fuehrt, auf der es nichts anlegen darf, waere die leere
    // Zusage aus #700.
    const cta = r.view === 'approver' && navModuleAccess('rewards') === 'write'
      ? emptyRouteAction('/rewards', t('common.add')) : null;
    return html`<div class="widget widget--rewards" ${span}>
      ${header}
      ${widgetEmpty(t('dashboard.noRewards'), cta, 'rewards')}
    </div>`;
  }

  const spans = sizeSpans(size);
  // WER ALLEIN SAMMELT, SIEHT SEINEN WEG - auch als Elternteil im
  // Ein-Personen-Haushalt. Eine Uebersicht "je Kind" mit genau einer Zeile,
  // die man selbst ist, waere die Eltern-Sicht ohne Kinder.
  const body = own && members.length === 1
    ? renderRewardsSelf(own, r, spans, fill)
    : renderRewardsFamily(members, r, spans, fill);
  return html`<div class="widget widget--rewards" ${span}>
    ${header}
    ${body}
  </div>`;
}

/** Height the counting tiles add over the bar (#1359): every row of ten after the first. */
function rewardsTilesHeight(shown: RewardMember[], catalog: RewardCatalogItem[] | undefined) {
  return shown.reduce((sum, m) => {
    const tiles = goalTiles(m.balance, (rewardGoal as RewardGoalRule)(m.balance, catalog, m.goal_id) as Parameters<typeof goalTiles>[1]);
    return sum + (tiles ? (Math.ceil(tiles.total / 10) - 1) * TILE_PARTS.rewardsTilesRow : 0);
  }, 0);
}

/* Die Hoehe der Belohnungskachel aus denselben Zahlen wie ihre zwei Fassungen
 * (U1 b): die eigene (Stand, Ziel, juengste Punkte, offene Freigaben) oder die
 * der Familie (eine Zeile mit Balken je Mitglied, flach in 1x1). */
function rewardsTileModel(r: RewardsData, own: RewardMember | undefined, members: RewardMember[], spans: TileSpans, k = 0) {
  if (!members.length) return { items: 0 };
  const pendingAll = (Number(r.pending) || 0) + (Number(r.moneyPending) || 0);
  const recentAll = Array.isArray(r.recent) ? r.recent : [];
  if (own && members.length === 1) {
    // Mit k Zusatzzeilen (U14) k juengste Punkte mehr - in der kleinen
    // Kachel kommt mit der ersten auch die Ueberschrift.
    const recent = recentAll.slice(0, rewardsRecentCap(spans) + Math.max(0, k)).length;
    return {
      body: TILE_PARTS.rewardsSelfPad + TILE_PARTS.rewardsSelfGoal + rewardsTilesHeight([own], r.catalog)
        + (recent ? TILE_PARTS.rewardsGap + TILE_PARTS.rewardsRecentTitle + recent * TILE_PARTS.rewardsRecentRow : 0)
        + (pendingAll > 0 ? TILE_PARTS.rewardsGap + TILE_PARTS.rewardsFooter : 0),
    };
  }
  const cap = (spans.rows >= 2 ? REWARD_MEMBERS_TALL : REWARD_MEMBERS_SHORT) + Math.max(0, k);
  const shown = Math.min(members.length, cap);
  const pending = r.view === 'approver' ? pendingAll : 0;
  const more = members.length > shown;
  return {
    items: shown,
    row: spans.rows < 2 ? TILE_PARTS.rewardsMemberCompact : TILE_PARTS.rewardsMember,
    more: false,
    extra: rewardsTilesHeight(sortMembers(members).slice(0, shown), r.catalog) + (more ? TILE_PARTS.rewardsGap + TILE_PARTS.rewardsMore : 0) + (pending > 0 ? TILE_PARTS.rewardsGap + TILE_PARTS.rewardsFooter : 0),
  };
}


// --------------------------------------------------------
// Belohnungen-Widget: der eigene Weg zur Praemie, kein Wettbewerb
// --------------------------------------------------------

/* HIER STAND EINE RANGLISTE, UND SIE WAR FUER JEDEN DIESELBE (Critique
 * 2026-09-23, Persona Emma, 9). "1 Leo 60 / 2 Emma 30" las ein Kind als
 * Wettbewerb unter Geschwistern - PRODUCT.md verspricht jedem
 * Familienmitglied den eigenen Blick. Seitdem gibt es keinen Platz und keinen
 * hervorgehobenen Spitzenreiter mehr, und die Sicht folgt der Rolle, die das
 * Modul selbst fuer "darf freigeben" fragt (der Server liefert sie als
 * `view`, siehe routes/dashboard.js):
 *
 *   self     - das Kind sieht NUR sich: Stand, einen ruhigen Balken zur
 *              naechsten Praemie, die zuletzt verdienten Punkte;
 *   approver - Eltern sehen jedes Kind nebeneinander (nach Namen), je Kind
 *              Stand und Ziel, dazu die offenen Freigaben als Sprung;
 *   family   - Wandtablett und Mitglieder ohne eigene Punkte: wie die Eltern,
 *              ohne Freigaben.
 *
 * Das Ziel waehlt /utils/reward-goal.ts, dieselbe Regel wie der Balken auf der
 * Belohnungen-Seite - zwei Balken mit zwei Zielen waeren zwei Wahrheiten. */

/** So viele Mitglieder zeigt die Eltern-Sicht je Kachelhoehe; der Rest spricht als Zahl. */
const REWARD_MEMBERS_SHORT = 2;
const REWARD_MEMBERS_TALL = 5;
