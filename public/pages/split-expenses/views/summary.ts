/**
 * The balance of the chosen group (glance and cards) and the total of all groups.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import { metricGlanceHtml, wireMetricGlance } from '/utils/metric-glance.js';
import { state, splitState } from '../state.ts';
import { debtSentence, isArchivedView, money } from '../common.ts';
import type { BalanceRow, CurrencyTotal } from '../types.ts';

/**
 * Pure: der eigene Saldo in der GEWAEHLTEN Gruppe, in der Form der
 * Dashboard-Summen (`[{ amount, currency }]`, je Waehrung eine Zeile; leer =
 * ausgeglichen). Quelle sind die Salden der Gruppe (`balances.balances`, eine
 * Zeile je Mitglied und Waehrung, `net` mit Vorzeichen): positiv bekommt man,
 * negativ schuldet man. Wer in der Gruppe keinen Saldo hat, bekommt zwei leere
 * Listen.
 */
export function ownGroupBalance(balances: BalanceRow[] = state.balances?.balances ?? [], userId: number | null | undefined = state.user?.id) {
  const own = userId == null ? [] : balances.filter((row) => Number(row.user_id) === Number(userId));
  const part = (sign: number) => own
    .filter((row) => Math.sign(Number(row.net_minor ?? Number(row.net) * 100)) === sign)
    .map((row) => ({ amount: String(row.net).replace(/^-/, ''), currency: row.currency }));
  return { owed: part(1), owing: part(-1) };
}

/** Die eigene Summe ueber alle aktiven Gruppen (Dashboard des Servers), in der Form von ownGroupBalance(). */
function allGroupsBalance() {
  const rows = (list: CurrencyTotal[] | undefined) => (list || []).map((row) => ({ amount: String(row.amount).replace(/^-/, ''), currency: row.currency }));
  return { owed: rows(state.dashboard?.total_owed), owing: rows(state.dashboard?.total_owing) };
}

/** Eine Suche, die keine Gruppe trifft: ein Leerzustand an der Liste, nicht "Noch keine Gruppen". */
export function isGroupSearchMiss() {
  return Boolean(state.query) && !state.groups.length;
}

/** "24,14 € · 12,00 $" aus Summenzeilen; ohne Zeile die Null in der Standardwaehrung. */
function totalsText(rows: CurrencyTotal[]) {
  return rows.length ? rows.map((r) => money(r.amount, r.currency)).join(' · ') : money(0, state.meta!.default_currency);
}

/**
 * Die Summe ueber ALLE Gruppen steht in der Gruppenwahl (Entscheidung R17,
 * E5), ueber der Liste, deren Gruppen sie zusammenzaehlt. Im Archiv entfaellt
 * sie: die Summen des Servers zaehlen die aktiven Gruppen.
 */
function renderGroupsTotal() {
  const el = splitState._container!.querySelector<HTMLElement>('#split-groups-total');
  if (!el) return;
  const owed = state.dashboard?.total_owed || [];
  const owing = state.dashboard?.total_owing || [];
  el.hidden = isArchivedView() || !state.groups.length;
  // Dieselbe Regel wie die Kennzahl (R22, D9): nur die Richtung, die nicht
  // null ist - "Du bekommst 0,00 €" war eine Aussage ohne Inhalt.
  const part = (label: string, rows: CurrencyTotal[]) => (rows.length
    ? html`<span class="split-groups-total__part">${label} <strong>${totalsText(rows)}</strong></span>`
    : nothing);
  draw(el, html`<span class="split-groups-total__label">${t('splitExpenses.allGroups')}</span>
    ${owed.length || owing.length
    ? html`${part(t('splitExpenses.youAreOwed'), owed)}
    ${part(t('splitExpenses.youOwe'), owing)}`
    : html`<span class="split-groups-total__part">${t('splitExpenses.balanced')}</span>`}`);
}

/**
 * EINE SALDO-AUSSAGE, MIT NAMEN (R22 D9, Critique R24 G4-Aufteilung-P2-6).
 * Mobil stand "Du schuldest" dreimal untereinander: die Kennzahl "Du schuldest
 * 24,14 €", darunter die Salden-Zeile "Du schuldest Alex Johnson 24,14 €".
 * Steht in der Gruppe genau EINE Schuld und betrifft sie mich, ist sie die
 * Kennzahl - mit dem Namen des Gegenuebers -, und die Salden-Liste laesst sie
 * weg. Erst ab zwei Gegenuebern (oder bei einer Schuld zwischen anderen)
 * fuehrt die Liste. Im Archiv-Leerzustand und ohne Gruppe nie.
 */
export function foldedDebt() {
  if (!state.activeGroupId || isGroupSearchMiss()) return null;
  const debts = state.balances?.simplified_debts || [];
  if (debts.length !== 1) return null;
  const me = Number(state.user?.id);
  const [debt] = debts;
  return Number(debt.from_user_id) === me || Number(debt.to_user_id) === me ? debt : null;
}

export function renderSummary() {
  const summary = splitState._container!.querySelector<HTMLElement>('#split-summary')!;
  // DIE KURZZEILE GEHOERT DER GEWAEHLTEN GRUPPE (Entscheidung R17, E5). Bis R17
  // stand hier die Summe ueber alle Gruppen - "Du schuldest 196,14 €" direkt
  // ueber dem Saldo der Gruppe "Linda schuldet Alex 24,14 €": zwei Zahlen fuer
  // scheinbar dieselbe Frage. Die Summe aller Gruppen steht jetzt in der
  // Gruppenwahl (renderGroupsTotal()).
  // OHNE GEWAEHLTE GRUPPE (Suche ohne Treffer, Critique R23 P1) gilt die Summe
  // ueber ALLE aktiven Gruppen - sonst stand hier "Ausgeglichen 0,00 €", eine
  // Aussage ueber eine Gruppe, die es in diesem Bild nicht gibt.
  const { owed, owing } = isGroupSearchMiss() && !isArchivedView() ? allGroupsBalance() : ownGroupBalance();
  renderGroupsTotal();
  // Geteilte Kennzahlkarte des Budget-Moduls (budget.css). Die frühere eigene
  // .split-summary-card war die dritte von fünf Bauarten im selben Modul
  // (Critique 2026-07-30, P0).
  // Rolle `total`: die Richtung steht im Label („Du bekommst" / „Du schuldest"),
  // nicht im Vorzeichen - deshalb der Ton explizit statt aus der Zahl.
  // Die Zahl der Gruppen steht auch am Kopf der Liste, die sie zaehlt - mobil
  // ist sie dort die einzige (split-expenses.css, R10 L11).
  const count = splitState._container!.querySelector('#split-group-count');
  if (count) count.textContent = String(state.groups.length);
  const owedText = totalsText(owed);
  const owingText = totalsText(owing);
  // DER BEREICH STEHT IM LABEL (Critique R19, P1 Desktop-Komposition): die
  // Karten nennen ihre Gruppe, die Gruppenzahl steht am Kopf der Liste, die sie
  // zaehlt (`#split-group-count`). Die Kurzzeile (nur schmal, direkt ueber der
  // Gruppenwahl, die den Namen traegt) nennt sie nicht (R19).
  const group = state.groups.find((g) => g.id === state.activeGroupId)?.name;
  const inGroup = (plain: string, scoped: string) => (group ? t(scoped, { group }) : t(plain));
  /* EINE SALDO-AUSSAGE (R22, D9). Bis dahin standen beide Richtungen da, und
   * gross die erste: mobil "Du bekommst 0,00 €" in Display-Groesse, klein
   * daneben "Du schuldest 24,14 €", am Desktop zwei 210px-Karten, eine davon
   * eine Null - drei Saetze fuer eine Antwort. Die Kennzahl ist jetzt die
   * Richtung, die nicht null ist; ohne Saldo "Ausgeglichen". Nur wer in einer
   * Gruppe in zwei Waehrungen in beide Richtungen steht, sieht beide. */
  const both = owed.length > 0 && owing.length > 0;
  const folded = both ? null : foldedDebt();
  const lead: { text?: string, label?: string, scoped?: string, value: string, tone: 'positive' | 'neutral' } = folded
    ? {
      text: debtSentence(folded),
      value: money(folded.amount, folded.currency),
      tone: Number(folded.to_user_id) === Number(state.user?.id) ? 'positive' : 'neutral',
    }
    : owing.length && !owed.length
    ? { label: 'splitExpenses.youOwe', scoped: 'splitExpenses.youOweInGroup', value: owingText, tone: 'neutral' }
    : owed.length
      ? { label: 'splitExpenses.youAreOwed', scoped: 'splitExpenses.youAreOwedInGroup', value: owedText, tone: 'positive' }
      : { label: 'splitExpenses.balanced', scoped: 'splitExpenses.balancedInGroup', value: owedText, tone: 'neutral' };
  const glance = splitState._container!.querySelector('#split-glance');
  if (glance) {
    const expanded = summary?.classList?.contains('is-expanded') ?? false;
    // Eine Zahl: die Kurzzeile ohne Aufklapper (metric-glance.js) - die Karte
    // darunter wiederholte nur dieselbe Zahl mit dem Gruppennamen.
    draw(glance, html`${foreign(metricGlanceHtml({
      ...(both ? { id: 'split-glance-more', controls: 'split-summary', expanded } : {}),
      label: lead.text ?? t(lead.label!),
      value: lead.value,
      tone: lead.tone,
      // Eine offene Schuld in der Gruppe ist Alltag, kein Alarm (Critique R21,
      // D8): Textfarbe. „Du bekommst" darf gruen bleiben wie eine Einnahme.
      flows: both ? [{ label: t('splitExpenses.youOwe'), amount: owingText, tone: '' }] : [],
    }))}`);
    if (both) wireMetricGlance(glance, 'split-glance-more');
  }
  // DER TON GILT DEM BETRAG, NICHT DER KARTE (Critique 2026-10-05, R16): Null
  // ist weder Gewinn noch Schuld.
  const card = (label: string, value: string, tone: string) => html`
    <div class="metric-card${tone === 'positive' ? ' metric-card--positive' : ''}">
      <div class="metric-card__label">${label}</div>
      <div class="metric-card__value">${value}</div>
    </div>`;
  draw(summary, both
    ? html`${card(inGroup('splitExpenses.youAreOwed', 'splitExpenses.youAreOwedInGroup'), owedText, 'positive')}${card(inGroup('splitExpenses.youOwe', 'splitExpenses.youOweInGroup'), owingText, 'neutral')}`
    : card(lead.text ?? inGroup(lead.label!, lead.scoped!), lead.value, lead.tone));
}
