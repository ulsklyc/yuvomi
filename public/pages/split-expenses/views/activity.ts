/**
 * The activity of the group with paging and the reverse action.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { html, nothing } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { zonedDateKey } from '/shared/timezone.ts';
import { state, splitState } from '../state.ts';
import { isArchivedView, isSplitGuest, money, paymentParams, readOnly } from '../common.ts';
import { ACTIVITY_PAGE, activityPath, nextActivityCursor } from '../data.ts';
import { reverseSettlement } from '../group-actions.ts';
import { openSettlementIncomeModal, renderLinkedIncomeBadge } from '../dialogs/settlement-income.ts';
import { jumpToRecurring } from './recurring.ts';
import type { ActivityItem } from '../types.ts';

/**
 * "Mehr laden" im Verlauf (#1309): die naechste Seite hinter dem Cursor,
 * angehaengt an das Geladene. Ein zweiter Klick, waehrend eine Seite unterwegs
 * ist, tut nichts. Kommt die Antwort erst nach einem Gruppenwechsel oder einem
 * Neuladen an, gehoert sie zu einem Stand, den es nicht mehr gibt, und wird
 * verworfen. Lesen ist keine Handlung - der Knopf steht bei jedem Recht und im
 * Archiv.
 */
export async function loadMoreActivity() {
  const cursor = state.activityCursor;
  const groupId = state.activeGroupId;
  if (!cursor || !groupId || state.activityLoadingMore) return;
  const generation = splitState._activityGeneration;
  state.activityLoadingMore = true;
  const hadFocus = typeof document !== 'undefined'
    && document.activeElement?.matches?.('[data-activity-more]');
  renderActivityBox({ keepFocus: hadFocus });
  let res;
  try {
    res = await api.get(activityPath(groupId, ACTIVITY_PAGE, cursor));
  } catch (err) {
    // Der Knopf muss wieder bedienbar sein; die Meldung selbst geht an die
    // globale Fehleranzeige.
    if (generation === splitState._activityGeneration) {
      state.activityLoadingMore = false;
      renderActivityBox({ keepFocus: hadFocus });
    }
    throw err;
  }
  if (generation !== splitState._activityGeneration || groupId !== state.activeGroupId) return;
  state.activityLoadingMore = false;
  const seen = new Set(state.activity.map((item) => item.id));
  state.activity = [...state.activity, ...(res?.data || []).filter((item: ActivityItem) => !seen.has(item.id))];
  state.activityCursor = nextActivityCursor(res);
  renderActivityBox({ keepFocus: hadFocus });
}

/**
 * Verlauf der Gruppe. Eine eingetragene Zahlung nennt, wer wem wie viel
 * gezahlt hat, und traegt ihren Stand (#1309): storniert ist ein ZEICHEN, das
 * bei jedem Recht stehen bleibt; „Stornieren" ist eine Handlung und erscheint
 * nur, wenn der Server `can_reverse` meldet (Verwalter oder wer sie
 * eingetragen hat - die Regel wohnt dort), das Modul beschreibbar ist und die
 * Gruppe nicht im Archiv liegt.
 */
export function renderActivity(): Markup {
  if (!state.activity.length) return html`<div class="split-muted">${t('splitExpenses.noActivity')}</div>`;
  const actionable = !readOnly() && !isArchivedView();
  const items = state.activity.map((item) => activityItem(item, actionable));
  // "Mehr laden" (#1309) ist Lesen, keine Handlung: er steht bei jedem Recht
  // und im Archiv, solange der Server eine weitere Seite meldet.
  // Waehrend eine Seite unterwegs ist: `aria-disabled` statt `disabled`, damit
  // der Knopf den Fokus behaelt (ein gesperrter Knopf verliert ihn an die
  // Seite); den zweiten Klick faengt loadMoreActivity() ab.
  const busy = state.activityLoadingMore;
  const more = state.activityCursor
    ? html`<button type="button" class="btn btn--secondary split-activity-more" data-activity-more aria-disabled=${busy ? 'true' : nothing} aria-busy=${busy ? 'true' : nothing}>${t('splitExpenses.loadMoreActivity')}</button>`
    : nothing;
  return html`<div class="split-activity-list row-carrier" tabindex="-1">${items}</div>${more}`;
}

/**
 * Welche Ausgabe Migration v226 wiederhergestellt (#1382) oder v227 entfernt
 * hat (#1445): Titel und gebuchter Betrag, damit mehrere solcher Eintraege
 * unterscheidbar sind. Eine entfernte Ausgabe steht in keiner Liste mehr -
 * was der Eintrag nennt, kommt allein aus seinen Metadaten. Den Betrag
 * rechnet der Server in `amount` um - er kennt die Nachkommastellen je
 * Waehrung (ISO 4217), der Browser nicht.
 */
const LEDGER_REPAIR_ACTIVITY = new Set(['ledger_restored', 'ledger_removed']);

function restoredDetail(item: ActivityItem): Markup | null {
  if (!LEDGER_REPAIR_ACTIVITY.has(item.type) || !item.metadata?.title) return null;
  const { title, amount, currency } = item.metadata;
  const sum = amount != null && currency ? ` · ${money(amount, currency)}` : '';
  return html`<span class="split-activity-payment">${`${title}${sum}`}</span>`;
}

/**
 * WELCHE AUSGABE (Re-Critique 2026-09-27, A5 P2-8 / R10 L11). Der Verlauf las
 * fuenfmal „Ausgabe erstellt - Alex Johnson - 23.09.2026", ohne zu sagen,
 * welche - daneben nannte „Letzte Ausgaben" das Objekt.
 *
 * Titel UND Betrag kommen aus den Metadaten, die der Server beim Schreiben
 * festhaelt (#1607): der Verlauf ist Geschichte. Aus der geladenen Ausgabe
 * gelesen, zeigte jeder fruehere Eintrag den HEUTIGEN Betrag - eine
 * Bearbeitung schrieb „erstellt ueber 50" nachtraeglich auf 10 um. Ein Eintrag
 * von vor dem Snapshot traegt keinen Betrag; dann bleibt der Titel allein, der
 * heutige Betrag waere fuer damals geraten. Die Dezimalform `amount` rechnet
 * der Server (ISO 4217 kennt er, der Browser nicht).
 *
 * Nur der Titel eines Kommentars darf noch aus der geladenen Ausgabe kommen:
 * aeltere Kommentar-Eintraege tragen keine Metadaten, und der Titel benennt
 * die Ausgabe, er behauptet keinen Stand von damals.
 */
const EXPENSE_ACTIVITY = new Set(['expense_created', 'expense_edited', 'expense_deleted', 'comment_added', 'recurring_created', 'recurring_generated', 'recurring_auto_paused', 'recurring_edited', 'recurring_deleted']);

function expenseDetail(item: ActivityItem): Markup | null {
  if (!EXPENSE_ACTIVITY.has(item.type)) return null;
  const { title: snapshotTitle, amount, currency } = item.metadata || {};
  const loaded = !snapshotTitle && item.type === 'comment_added' && item.entity_type === 'expense' && item.entity_id != null
    ? state.expenses.find((e) => e.id === Number(item.entity_id))
    : null;
  const title = snapshotTitle || loaded?.title;
  if (!title) return null;
  const sum = amount != null && currency ? ` · ${money(amount, currency)}` : '';
  return html`<span class="split-activity-payment">${`${title}${sum}`}</span>`;
}

/**
 * Ein Eintrag des Verlaufs. Nachgeladene Seiten laufen durch dieselbe Funktion
 * und dieselbe Klick-Delegation am Verlauf - ein Storno-Knopf auf Seite drei
 * ist derselbe Knopf wie auf Seite eins.
 *
 * Das Datum ist der Tag in der Haushaltszone: `created_at` ist ein Zeitpunkt in
 * UTC, und `slice(0, 10)` darauf waere der UTC-Tag - 23:30 UTC in Berlin ist
 * schon der naechste Tag.
 */
function activityItem(item: ActivityItem, actionable: boolean): Markup {
  const settlement = item.settlement;
  const params = settlement ? paymentParams(settlement) : null;
  // Eine geloeschte Ausgabe (#1382) bleibt im Verlauf lesbar: der Eintrag, der
  // sie angelegt hat, traegt „Geloescht" als Zeichen und ist durchgestrichen -
  // wie eine stornierte Zahlung. Der Loesch-Eintrag selbst nennt nur, was
  // geloescht wurde; sein Typ sagt den Rest. Titel und Betrag kommen wie bei
  // jedem Ausgaben-Eintrag aus den Metadaten (`expenseDetail`), `item.expense`
  // sagt nur, ob es die Ausgabe noch gibt.
  const expenseGone = Boolean(item.expense?.deleted_at) && item.type !== 'expense_deleted';
  const detail = settlement
    ? html`<span class="split-activity-payment">${t('splitExpenses.paymentDetail', params!)}</span>`
    : restoredDetail(item) ?? expenseDetail(item) ?? nothing;
  let reversed: Markup = nothing;
  if (settlement?.reversed_at) {
    reversed = html`<span class="split-activity-reversed">${t('splitExpenses.paymentReversed')}</span>`;
  } else if (expenseGone) {
    reversed = html`<span class="split-activity-reversed">${t('splitExpenses.expenseDeleted')}</span>`;
  }
  const incomeBadge: Markup = settlement && !isSplitGuest() ? renderLinkedIncomeBadge(settlement) : nothing;
  const canAddIncome = Boolean(settlement && !settlement.reversed_at && !settlement.budget_income
    && !settlement.budget_income_recorded && !isSplitGuest() && actionable);
  const canReverse = Boolean(settlement?.can_reverse && !settlement.reversed_at && actionable);
  let action: Markup = nothing;
  if (canAddIncome && canReverse) {
    action = html`<div class="split-activity-actions">
      <button type="button" class="btn btn--secondary split-add-income" data-add-settlement-income="${settlement!.id}" aria-label="${t('splitExpenses.addSettlementIncomeLabel', params!)}">${t('splitExpenses.addSettlementIncome')}</button>
      <button type="button" class="btn btn--secondary split-reverse-payment" data-reverse-settlement="${settlement!.id}" aria-label="${t('splitExpenses.reversePaymentLabel', params!)}">${t('splitExpenses.reversePayment')}</button>
    </div>`;
  } else if (canReverse) {
    action = html`<button type="button" class="btn btn--secondary split-reverse-payment" data-reverse-settlement="${settlement!.id}" aria-label="${t('splitExpenses.reversePaymentLabel', params!)}">${t('splitExpenses.reversePayment')}</button>`;
  } else if (canAddIncome) {
    action = html`<button type="button" class="btn btn--secondary split-add-income" data-add-settlement-income="${settlement!.id}" aria-label="${t('splitExpenses.addSettlementIncomeLabel', params!)}">${t('splitExpenses.addSettlementIncome')}</button>`;
  }
  // "Automatisch pausiert" fuehrt zu seiner Serie (#1647): dort steht der
  // Grund, und wer darf, repariert sie. Hinsehen ist Lesen - der Knopf steht
  // bei jedem Recht und im Archiv, aber nur, solange es die Serie noch gibt.
  const pausedSeries = item.type === 'recurring_auto_paused' && item.entity_type === 'recurring_expense'
    ? state.recurring.find((r) => r.id === Number(item.entity_id))
    : null;
  if (pausedSeries) {
    action = html`<button type="button" class="btn btn--secondary split-reverse-payment" data-recurring-jump="${pausedSeries.id}" aria-label="${`${pausedSeries.title} - ${t('splitExpenses.recurring.show')}`}">${t('splitExpenses.recurring.show')}</button>`;
  }
  return html`
    <div class="split-activity-item${settlement?.reversed_at || expenseGone ? ' split-activity-item--reversed' : ''}">
      <span class="split-activity-dot"></span>
      <div>
        <strong>${t(`splitExpenses.activityType.${item.type}`)}</strong>
        ${detail}
        <span>${item.actor_name || t('splitExpenses.system')} · ${dateText(zonedDateKey(item.created_at))}</span>
        ${reversed}${incomeBadge}
      </div>
      ${action}
    </div>
  `;
}

/**
 * Zeichnet nur den Verlauf neu, nicht die ganze Gruppe: der Klick-Lauscher
 * haengt am Kasten `.split-activity`, der stehen bleibt. Hatte "Mehr laden" den
 * Fokus, bekommt ihn der neue Knopf - oder, ist alles geladen, die Liste, damit
 * er nicht auf den Seitenanfang faellt.
 */
function renderActivityBox({ keepFocus = false } = {}) {
  const box = splitState._container?.querySelector('.split-activity');
  if (!box) return;
  draw(box, renderActivity());
  if (!keepFocus) return;
  (box.querySelector<HTMLElement>('[data-activity-more]') || box.querySelector<HTMLElement>('.split-activity-list'))?.focus?.();
}

/** Delegierter Klick im Verlauf: "Mehr laden" liest, "Als Einnahme" verknuepft, "Stornieren" storniert. */
export function onActivityClick(e: Event) {
  if ((e.target as Element).closest<HTMLElement>('[data-activity-more]')) return loadMoreActivity();
  const jump = (e.target as Element).closest<HTMLElement>('[data-recurring-jump]');
  if (jump) return jumpToRecurring(Number(jump.dataset.recurringJump));
  const addIncome = (e.target as Element).closest<HTMLElement>('[data-add-settlement-income]');
  if (addIncome) {
    const settlement = state.activity.find((item) => item.settlement?.id === Number(addIncome.dataset.addSettlementIncome))?.settlement;
    if (settlement) return openSettlementIncomeModal(settlement);
    return undefined;
  }
  const btn = (e.target as Element).closest<HTMLElement>('[data-reverse-settlement]');
  if (!btn) return undefined;
  return reverseSettlement(Number(btn.dataset.reverseSettlement));
}
