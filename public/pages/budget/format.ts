/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { t, formatMonthYear } from '/i18n.js';
import { budgetPeriod, budgetMonthOf } from '/shared/budget-period.ts';
import { dateText, budgetRangeText, withBudgetRange } from '/utils/date-format.ts';
import { toLocalDateKey, parseLocalDateKey, addLocalDays, todayKey } from '/shared/date.ts';
import { formatMoney, formatSignedAmount } from '/utils/money.ts';
import { fitMetricLeads, trendValence, trendIcon } from '/utils/metric-card.ts';
import { html, nothing } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { state } from './state.ts';
import { viewCurrency, summableAmount, accountKnown } from './accounts.ts';
import type { BudgetEntry, BudgetLoan, BudgetSummary } from './types.ts';

interface CategorySummaryRow {
  category: string;
  income: number;
  expenses: number;
  total: number;
  transfers?: number;
  [key: string]: any;
}

// --------------------------------------------------------
// Formatierung
// --------------------------------------------------------

// currency-Override für Darlehen in Fremdwährung (#582); ohne Argument gilt
// unverändert die haushaltweite Budget-Währung.
// Format und Vorzeichen kommen aus utils/money.ts - EINE Quelle für das ganze
// Modul, damit dieselbe Zahl nicht in zwei Untertabs verschieden geschrieben ist.
export function formatAmount(n: number, currency = state.currency): string {
  return formatMoney(n, currency);
}

/* DIE UMBUCHUNGS-KARTE (#2207). Ohne Kontofilter eine Zahl: was den Monat
 * ueber Umbuchungen verlassen hat; eingehend waere dieselbe Summe, weil sich
 * beide Haelften aufheben. Auf EIN Konto gefiltert zaehlt die Richtung: eine
 * Umbuchung, die auf dem Konto ankommt, stand bis dahin in Liste und
 * Kontostand, aber in keiner Karte. Dann zwei Zeilen, Eingang und Ausgang,
 * mit Vorzeichen und bewusst ohne Netto - die Bilanz bleibt Einnahmen minus
 * Ausgaben. Der Server liefert `transfers_in` nur im Kontofilter. */
export function transferSummary(s: BudgetSummary): Markup {
  const out = Number(s?.transfers) || 0;
  const filtered = state.accountFilterId && s?.transfers_in !== undefined;
  if (!filtered) {
    return out > 0 ? html`<div class="metric-card budget-transfer-summary"><div class="metric-card__label">${t('budget.summaryTransfers')}</div><div class="metric-card__value">${amountByRole(out, 'total', { currency: viewCurrency() }).text}</div></div>` : nothing;
  }
  const incoming = Number(s.transfers_in) || 0;
  if (!(incoming > 0) && !(out > 0)) return nothing;
  const flow = (key: string, n: number) => html`<div class="budget-transfer-summary__flow"><dt class="budget-transfer-summary__flow-label">${t(key)}</dt><dd class="budget-transfer-summary__flow-value">${amountByRole(n, 'flow', { currency: viewCurrency() }).text}</dd></div>`;
  return html`<div class="metric-card budget-transfer-summary budget-transfer-summary--split">
      <div class="metric-card__label" id="budget-transfer-summary-label">${t('budget.summaryTransfers')}</div>
      <dl class="budget-transfer-summary__flows" aria-labelledby="budget-transfer-summary-label">${flow('budget.summaryTransfersIn', incoming)}${flow('budget.summaryTransfersOut', -out)}</dl>
    </div>`;
}

/**
 * Die Trend-Zeile einer Kennzahl als Vorlage: dasselbe Markup wie
 * `trendMarkup()` (utils/metric-card.ts), Valenz und Pfeil aus denselben
 * Funktionen, der Text gebunden statt escaped. Budget setzt kein `betterWhen`
 * (die Farbe bleibt neutral); ein Paritaetstest (test:budget-ui) haelt beide gleich.
 */
export function trendTemplate({ delta, text, icon = true }: { delta: number; text: string; icon?: boolean }): Markup {
  return html`<span class="metric-card__trend metric-card__trend--${trendValence(delta, null)}">${icon
    ? html`<i data-lucide="${trendIcon(delta)}" class="icon-sm" aria-hidden="true"></i>`
    : nothing}${text}</span>`;
}

// Betrag mit Rolle: die Rolle entscheidet Vorzeichen und Farbe gemeinsam.
// Siehe die Rollentabelle in utils/money.ts.
export function amountByRole(
  n: number,
  role: 'flow' | 'total' | 'balance' | 'plain',
  { currency = state.currency, tone, block }: {
    currency?: string;
    tone?: 'positive' | 'negative' | 'neutral';
    block?: string;
  } = {},
) {
  return formatSignedAmount(n, { currency, role, tone, block });
}

// Beträge eines Darlehens stehen in dessen eigener Währung (#582).
export function formatLoanAmount(n: number, loan: BudgetLoan | null | undefined): string {
  return formatAmount(n, loan?.currency || state.currency);
}

// Gegenwert eines Darlehensbetrags in Budget-Währung, z. B. „≈ 4.600,00 €".
// '' bei Darlehen ohne Fremdwährung, damit der Normalfall unverändert bleibt.
export function loanBudgetEquivalent(n: number, loan: BudgetLoan | null | undefined): string {
  if (!loan?.is_foreign_currency) return '';
  return t('budget.loanConvertedAmount', { amount: formatAmount(Number(n || 0) * Number(loan.exchange_rate || 1)) });
}

// Reihenfolge und Fuegung von Monat und Jahr kommen aus der Sprache (#1607),
// nicht aus einem Leerzeichen zwischen zwei Teilen.
export function formatMonthLabel(ym: string): string {
  const [y, m] = ym.split('-');
  return formatMonthYear(y, m);
}

export function addMonths(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

// Der Monat, in dem der HAUSHALT gerade lebt. Aus der Browser-Uhr gelesen
// sprang das Budget in der Nacht zum Monatsersten in einer anderen Zone einen
// Monat zu frueh oder zu spaet um (#829, Nachlese #851).
export function currentMonth() {
  return monthOfDay(todayKey());
}

/** The budget month (YYYY-MM) a day falls in, by the household's start day. */
export function monthOfDay(dateKey: string): string {
  return budgetMonthOf(dateKey, state.budgetMonthStart);
}

/** The days behind a month's name; '' while it is the calendar month. */
export function periodRangeText(ym: string): string {
  return budgetRangeText(ym, state.budgetMonthStart);
}

/** The days behind the head of the statistics: of the month or of the year; a week is its own days. */
export function reportRangeText(): string {
  const month = monthOfDay(state.reportAnchor);
  if (state.range === 'month') return periodRangeText(month);
  if (state.range !== 'year') return '';
  const year = month.slice(0, 4);
  return budgetRangeText(`${year}-01`, state.budgetMonthStart, `${year}-12`);
}

/** A budget month named in running text: its name, and its days beside it (#2063). */
export function formatBudgetMonth(ym: string): string {
  return withBudgetRange(formatMonthLabel(ym), ym, state.budgetMonthStart);
}

/** Liegt der ganze Monat nach heute? Dann ist jede seiner Buchungen erwartet. */
export function isForecastMonth(ym: string): boolean {
  return ym > currentMonth();
}

/** Eine gebuchte Zeile mit einem Datum nach heute ist noch nicht passiert. */
export function isUpcomingEntry(entry: BudgetEntry): boolean {
  return !entry.is_pending && entry.date > todayKey();
}

// Tagesanker für einen Monat: im laufenden Monat der heutige Tag, sonst der
// Monatserste. So landet ein Wechsel Budget → Berichte im gewählten Monat,
// ohne bei „Woche" auf einen willkürlichen Tag zu springen.
export function anchorForMonth(ym: string): string {
  return ym === currentMonth() ? todayKey() : budgetPeriod(ym, state.budgetMonthStart).from;
}

// Ein Schritt in der Auflösung des jeweiligen Tabs.
export function stepAnchor(anchor: string, range: string, dir: number): string {
  if (range === 'week') return addLocalDays(anchor, 7 * dir);
  // Off the calendar month the step is made in budget months, not in dates.
  if (state.budgetMonthStart !== 1) {
    const month = addMonths(monthOfDay(anchor), range === 'month' ? dir : 12 * dir);
    return budgetPeriod(month, state.budgetMonthStart).from;
  }
  const d = parseLocalDateKey(anchor);
  if (range === 'month') d.setMonth(d.getMonth() + dir);
  else d.setFullYear(d.getFullYear() + dir);
  return toLocalDateKey(d);
}

// Kopf-Label der Berichte: dasselbe Format wie im Budget-Tab, nur in der
// gewählten Auflösung. Monat und Jahr sind lokal ableitbar; die Wochengrenzen
// legt der Server fest, deshalb steht dort sein gemeldeter Zeitraum. Der bleibt
// über Tabwechsel hinweg stehen, statt zwischendurch auf das Ankerdatum
// zurückzufallen - ein einzelner Tag im Kopf las sich wie eine Tagesansicht.
export function reportPeriodLabel() {
  if (state.range === 'year') return monthOfDay(state.reportAnchor).slice(0, 4);
  if (state.range === 'month') return formatMonthLabel(monthOfDay(state.reportAnchor));
  return state.reportPeriod;
}

export function setHtml(element: Element, markup: Markup): void {
  // draw() zeichnet mit frischen Knoten samt Icons (lit-draw.ts).
  draw(element, markup);
  // Leitzahl in fester Stufe, kleiner nur bei Ueberlauf (R23, D12).
  fitMetricLeads(element);
}

// Richtung (#638): Bei einem aufgenommenen Kredit geht die Rate raus. Vorzeichen,
// Farbe und Kategorie hängen deshalb an loan.direction, nicht mehr fest an „Einnahme".
export function isBorrowedLoan(loan: BudgetLoan | null | undefined): boolean {
  return loan?.direction === 'borrowed';
}

// Ein Datum ausserhalb der Monatsliste (Darlehensraten, Faelligkeit): Jahr nur
// ausserhalb des laufenden (R23, D11) - "19.10." stand neben "25.10.2026".
export function formatEntryDate(dateStr: string | null | undefined): string {
  return dateText(dateStr);
}

/* DIE BILANZ RECHNET MIT, WAS DIE LISTE SCHON ZEIGT (Re-Critique 2026-09-27,
 * A5 P3). Loeschen nahm die Zeile sofort aus der Liste, aber Saldo, Ein/Aus und
 * Kategorien blieben bis zum Commit (5 s Undo-Fenster) auf dem alten Wert - zwei
 * Aussagen ueber denselben Monat, die sich widersprachen. `sign` -1 rechnet die
 * Buchungen heraus, +1 (Undo) wieder hinein. Dieselben Regeln wie der Server
 * (`GET /budget/summary`): offene Buchungen (`is_pending`) zaehlen nur im
 * Offen-Hinweis, und nur Buchungen des Monats der Bilanz zaehlen - ein Undo
 * nach dem Blaettern rechnet nichts in den falschen Monat. Nach dem Commit
 * kommt ohnehin der Serverstand. Gibt eine neue Bilanz zurueck. */
export function summaryWith(summary: BudgetSummary | null, entries: BudgetEntry[], sign: number): BudgetSummary | null;
export function summaryWith(summary: BudgetSummary, entries: BudgetEntry[], sign: number): BudgetSummary;
export function summaryWith(summary: BudgetSummary | null, entries: BudgetEntry[], sign: number): BudgetSummary | null {
  if (!summary) return summary;
  const round = (n: number) => Math.round(n * 1e6) / 1e6;
  const next: BudgetSummary = {
    ...summary,
    byCategory: (summary.byCategory ?? []).map((row: CategorySummaryRow) => ({ ...row })),
    pending: summary.pending ? { ...summary.pending } : summary.pending,
  };
  for (const e of entries) {
    if (!Number.isFinite(Number(e?.amount)) || e.transfer_entry_id) continue;
    // Without a rate it is in no total (#3785); on an account that did not load, the total waits for the server.
    const amount = accountKnown(e) ? summableAmount(e) ?? 0 : 0;
    if (summary.month && monthOfDay(String(e.date ?? '')) !== summary.month) continue;
    const income = amount > 0 ? amount : 0;
    const expenses = amount < 0 ? amount : 0;
    if (e.is_pending) {
      if (!next.pending) continue;
      next.pending.count = Math.max(0, (next.pending.count || 0) + sign);
      next.pending.income = round((next.pending.income || 0) + sign * income);
      next.pending.expenses = round((next.pending.expenses || 0) + sign * expenses);
      continue;
    }
    next.income = round((next.income || 0) + sign * income);
    next.expenses = round((next.expenses || 0) + sign * expenses);
    next.balance = round((next.balance || 0) + sign * amount);
    let row = next.byCategory.find((r: CategorySummaryRow) => r.category === e.category);
    if (!row && sign > 0) {
      row = { category: e.category, income: 0, expenses: 0, total: 0 };
      next.byCategory.push(row);
    }
    if (!row) continue;
    row.income = round((row.income || 0) + sign * income);
    row.expenses = round((row.expenses || 0) + sign * expenses);
    row.total = round((row.total || 0) + sign * amount);
  }
  // Eine Kategorie ohne Buchung liefert der Server nicht - das Diagramm auch nicht.
  next.byCategory = next.byCategory.filter((r: CategorySummaryRow) => r.income !== 0 || r.expenses !== 0 || r.transfers! > 0);
  return next;
}
