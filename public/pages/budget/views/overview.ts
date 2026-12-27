/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import type { Markup } from '/utils/lit-draw.ts';
import { sharePercent, roundToCurrency } from '/utils/money.ts';
import { categoryColor, categoryTexture } from '/utils/budget-category-colors.ts';
import { glanceLeadClass } from '/utils/metric-glance.ts';
import { expandIn } from '/utils/collapse.ts';
import { state, budgetMod } from '../state.ts';
import { categoryLabel, categoryColors, subcategoryLabel, getSubcategories, expenseCategories } from '../categories.ts';
import { viewCurrency } from '../accounts.ts';
import { amountByRole, trendTemplate } from '../format.ts';
import { visibleEntries } from './ledger.ts';
import { optionalAttr } from '../attrs.ts';
import type { BudgetEntry, BudgetSummary } from '../types.ts';

type BlockKind = 'expenses' | 'income' | 'transfers';

interface CategoryRow {
  category: string;
  income?: number | null;
  expenses?: number | null;
  transfers?: number | null;
  total?: number | null;
  [key: string]: any;
}

interface ChartRow {
  category: string;
  amount: number;
}

interface ChartBlocks {
  expenses: ChartRow[];
  income: ChartRow[];
  transfers: ChartRow[];
}

/* ZWEI SKALEN STATT EINER (Critique 2026-09-25, P2). Einnahmen und Ausgaben
 * teilten sich ein Maximum (`maxAbs` ueber alle Kategorien): das Gehalt
 * setzte die Skala, und die Ausgaben schrumpften auf 2-68px - der Vergleich
 * UNTER den Ausgaben, die eigentliche Frage des Diagramms, war nicht mehr
 * abzulesen. Jetzt zwei Bloecke, jeder nach seinem eigenen Maximum. Die Anteile
 * bleiben ehrlich (kein Boden im Anteil): verglichen wird nur noch innerhalb
 * eines Blocks, und die Bloecke tragen ihren Namen und ihre Summe als Text.
 *
 * Die Bloecke rechnen mit den getrennten Summen je Kategorie (`income`,
 * `expenses` aus /budget/summary), nicht mit dem Saldo `total`: eine Kategorie
 * mit Ein- UND Ausgaben steht in beiden, und jeder Block summiert sich zu
 * seiner Kennzahl-Karte. Ohne die Felder (aeltere Antwort) entscheidet das
 * Vorzeichen des Saldos wie bisher. */
export function categoryBlocks(byCategory: CategoryRow[]): ChartBlocks {
  const part = (c: CategoryRow, kind: BlockKind): number => {
    if (kind === 'transfers') return Number(c.transfers) || 0;
    const own = kind === 'expenses' ? c.expenses : c.income;
    if (own != null) return Number(own) || 0;
    const total = Number(c.total) || 0;
    return kind === 'expenses' ? Math.min(total, 0) : Math.max(total, 0);
  };
  const block = (kind: BlockKind): ChartRow[] => byCategory
    .map((c) => ({ category: c.category, amount: part(c, kind) }))
    .filter((r) => r.amount !== 0)
    .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  return { expenses: block('expenses'), income: block('income'), transfers: block('transfers') };
}

const CHART_BLOCKS: Array<{ kind: BlockKind; labelKey: string }> = [
  { kind: 'expenses', labelKey: 'budget.expenses' },
  { kind: 'income', labelKey: 'budget.income' },
  { kind: 'transfers', labelKey: 'budget.summaryTransfers' },
];

function blockTotal(rows: ChartRow[]): number {
  return rows.reduce((sum: number, r: ChartRow) => sum + r.amount, 0);
}

/* KEIN MINUS UNTER "AUSGABEN" (R23, Critique g4). Der Blocktitel nennt die
 * Richtung schon - "Ausgaben -3.046,11 €" und darunter "-1.620,99 €" je Zeile
 * sagte sie in jeder Zeile ein zweites Mal. Ausgaben und Einnahmen stehen als
 * Betrag (Rolle `total`, die Richtung steht im Label); Umbuchungen behalten ihr
 * Vorzeichen, denn dort IST es die Auskunft (hinein oder hinaus). */
function blockAmountText(amount: number, kind: BlockKind): string {
  return kind === 'transfers'
    ? amountByRole(amount, 'flow', { currency: viewCurrency() }).text
    : amountByRole(amount, 'total', { currency: viewCurrency() }).text;
}

/* Wie in der Statistik: der Anteil steht nur bei Ausgaben, leise hinter dem Betrag. */
function categoryShare(part: number, total: number): Markup {
  return html` <span class="budget-bar-row__share">${sharePercent(part, total)}</span>`;
}

// Screenreader-Zusammenfassung des Kategorie-Diagramms (Audit 1.7): je Block
// Anzahl Kategorien + groesster Posten mit Anteil AM BLOCK - seit den
// getrennten Skalen ist ein Anteil an Einnahmen plus Ausgaben keine Aussage
// mehr. Wird als .sr-only-Text vor dem rein visuellen Balken-Chart ausgegeben.
export function chartSummary(byCategory: CategoryRow[]): string {
  const blocks = categoryBlocks(byCategory);
  return CHART_BLOCKS
    .filter(({ kind }) => blocks[kind].length)
    .map(({ kind, labelKey }) => {
      const rows = blocks[kind];
      const total = Math.abs(blockTotal(rows)) || 1;
      return `${t(labelKey)}: ${t('budget.chartSummary', {
        count: rows.length,
        top: categoryLabel(rows[0].category),
        pct: Math.round((Math.abs(rows[0].amount) / total) * 100),
      })}`;
    })
    .join('. ');
}

/* EINSPALTIG ZEIGT DAS DIAGRAMM DIE DREI GROESSTEN AUSGABEN (Critique
 * 2026-09-25, P1). Neun Kategorien kosteten mobil 483px - die erste Buchung
 * stand bei y=986, unter dem Falz, und auf 1024x768 (Sidebar, 740px Container)
 * ebenso. Die Frage „wohin ging das Geld" beantworten die groessten Ausgaben.
 * Der Einnahmen-Block steht dann nur als EINE Summenzeile im Titel des
 * Diagramms (sie teilt sich die Hoehe der Titelzeile, kostet also keine) und
 * kommt beim Aufklappen als eigener Block dazu. Gibt es keine Ausgaben, fuehrt
 * der Einnahmen-Block.
 *
 * Die Auswahl ist eine Markierung, keine Kuerzung der Daten: alle Zeilen
 * stehen im Markup, und budget.css blendet nur aus - und nur, solange die
 * Uebersicht einspaltig ist (dieselbe 960px-Container-Grenze wie der
 * Zweispalter). Neben den Buchungen hat das Diagramm seine eigene Spalte und
 * bleibt voll. Aufgeklappt gilt fuer den ganzen Besuch, auch ueber den
 * Monatswechsel. */
export const CHART_LEAD = 3;

function chartLeadKind(blocks: ChartBlocks): BlockKind {
  return blocks.expenses.length ? 'expenses' : blocks.income.length ? 'income' : 'transfers';
}

/** Blendet die einspaltige Kurzfassung etwas aus? Nur dann gibt es den Knopf. */
export function chartHasMore(blocks: ChartBlocks): boolean {
  const lead = chartLeadKind(blocks);
  return blocks[lead].length > CHART_LEAD
    || CHART_BLOCKS.some(({ kind }) => kind !== lead && blocks[kind].length > 0);
}

/* Die Summe des eingeklappten Einnahmen-Blocks, als zweite Zeile unter dem
 * Titel „Nach Kategorie". Sie steht nur, solange der Block selbst verborgen
 * ist (einspaltig, eingeklappt) - budget.css blendet sie sonst aus. */
export function chartIncomeLine(blocks: ChartBlocks): Markup {
  if (chartLeadKind(blocks) !== 'expenses' || !blocks.income.length) return nothing;
  return html`
          <p class="budget-chart-head__income">
            <span>${t('budget.income')}</span>
            <span class="budget-chart-head__income-amount">${amountByRole(blockTotal(blocks.income), 'flow', { currency: viewCurrency() }).text}</span>
          </p>`;
}

export function chartMoreLabel(count: number): string {
  return state.categoriesExpanded
    ? t('budget.showFewerCategories')
    : t('budget.showAllCategories', { count });
}

/* Auf- und Zuklappen ohne Neuaufbau: der Knopf behaelt Fokus und Position,
 * nur Klasse, aria-expanded und Beschriftung ziehen nach. ZWEI Knoepfe steuern
 * denselben Zustand - der im Diagrammkopf (einspaltig ab 640px) und die Zeile
 * der mobilen Kopfzeile (balanceGlance); je Breite ist nur einer zu sehen,
 * beide muessen aber dasselbe sagen, wenn die Breite wechselt. Die Zeile
 * behaelt ihren Namen („Alle Kategorien (N)"), ihr Zustand steht im Chevron
 * und in aria-expanded - wie jede Gruppenzeile. */
export function toggleCategoryChart(): void {
  state.categoriesExpanded = !state.categoriesExpanded;
  const section = budgetMod._container?.querySelector('.budget-chart-section');
  // Folded away entirely only on a phone; the wide view shows its first rows already (#1508).
  const appears = section && state.categoriesExpanded && getComputedStyle(section).display === 'none';
  section?.classList.toggle('is-expanded', state.categoriesExpanded);
  if (appears) void expandIn(section);
  for (const btn of budgetMod._container?.querySelectorAll('#budget-chart-more, #budget-categories-more') ?? []) {
    btn.setAttribute('aria-expanded', state.categoriesExpanded ? 'true' : 'false');
    const label = btn.querySelector('.budget-chart-more__label');
    if (label) label.textContent = chartMoreLabel(state.summary?.byCategory?.length ?? 0);
  }
}

/* MOBIL GEHOERT DER PLATZ DEM HAUPTBUCH (Re-Critique 2026-09-27, A5 P2-5).
 * Unter 640px standen Bilanz-Titel, drei Kennzahl-Karten und das Diagramm vor
 * den Buchungen - die erste Buchung bei y=634 von 844, knapp zwei Zeilen
 * sichtbar. Jetzt steht dort EINE kompakte Kopfzeile in einem Zeilentraeger:
 * Saldo mit Ein/Aus daneben, darunter die Zeile „Alle Kategorien (N)". Beide
 * Zeilen sind Aufklapper: die Bilanz klappt die Kennzahl-Karten samt
 * Vormonatstrend und „Nur Ausgaben" auf, die Kategorien das volle Diagramm -
 * nichts faellt weg, es wartet nur hinter einem Tipp.
 *
 * Nur Markup: budget.css zeigt den Traeger erst unter 640px und blendet dort
 * die eingeklappten Bereiche aus. Ab 640px bleibt alles wie es war (Karten,
 * Top 3, Zweispalter ab 960px Container). Der Traeger ist `.row-carrier`,
 * keine Kennzahl-Karte: eine Zeile, die zusammenfasst und aufklappt, wie die
 * Gruppenzeilen in Apple Wallet und Einstellungen.
 *
 * EINZEILIG BIS AUFGEKLAPPT (Critique 2026-10-16, P2 mobil): Saldo-Zeile plus
 * Ein/Aus-Zeile plus Kategorien-Zeile standen zusammen 136px hoch, die erste
 * Buchung bei y=354. `budget-glance--fold` stellt Etikett und Saldo in EINE
 * Zeile; Ein/Aus und die Kategorien-Zeile erscheinen erst, wenn die Bilanz
 * aufgeklappt ist (panel.css). Die Zahl fuehrt weiter, eine Stufe kleiner. */
export function balanceGlance(s: BudgetSummary, { expensesOnly, forecast, balanceTone }: { expensesOnly: boolean; forecast: boolean; balanceTone: string }): Markup {
  const tone = forecast ? 'forecast'
    : balanceTone === 'metric-card--balance-positive' ? 'positive'
      : balanceTone === 'metric-card--balance-negative' ? 'negative' : 'neutral';
  const lead = expensesOnly
    ? { label: t('budget.expenses'), value: amountByRole(s.expenses, 'total', { currency: viewCurrency() }).text, tone: 'neutral' }
    : { label: t(forecast ? 'budget.summaryTitleForecast' : 'budget.balance'), value: amountByRole(s.balance, 'balance', { currency: viewCurrency() }).text, tone };
  const flows = expensesOnly ? nothing : html`
        <span class="budget-glance__flows">
          <span class="budget-glance__flow">${t('budget.income')} <span class="budget-glance__amount">${amountByRole(s.income, 'total', { currency: viewCurrency() }).text}</span></span>
          <span class="budget-glance__flow">${t('budget.expenses')} <span class="budget-glance__amount">${amountByRole(s.expenses, 'total', { currency: viewCurrency() }).text}</span></span>
        </span>`;
  const count = s.byCategory?.length ?? 0;
  return html`
    <div class="row-carrier budget-glance budget-glance--fold ${(glanceLeadClass as (value?: string) => string)(lead.value)}">
      <button type="button" class="budget-glance__row budget-glance__balance" id="budget-balance-more"
              aria-expanded="${state.balanceExpanded ? 'true' : 'false'}" aria-controls="budget-balance-details">
        <span class="budget-glance__lead">
          <span class="budget-glance__label">${lead.label}</span>
          <span class="budget-glance__value budget-glance__value--${lead.tone}">${lead.value}</span>
        </span>${flows}
        <i data-lucide="chevron-down" class="icon-sm budget-glance__chevron" aria-hidden="true"></i>
      </button>
      ${count ? html`
      <button type="button" class="budget-glance__row budget-glance__categories" id="budget-categories-more"
              aria-expanded="${state.categoriesExpanded ? 'true' : 'false'}" aria-controls="budget-chart">
        <span class="budget-glance__title">${t('budget.showAllCategories', { count })}</span>
        <i data-lucide="chevron-down" class="icon-sm budget-glance__chevron" aria-hidden="true"></i>
      </button>` : nothing}
    </div>`;
}

/* Wie toggleCategoryChart: ohne Neuaufbau, der Knopf behaelt den Fokus. */
export function toggleBalanceDetails(): void {
  state.balanceExpanded = !state.balanceExpanded;
  const details = budgetMod._container?.querySelector('#budget-balance-details');
  details?.classList.toggle('is-expanded', state.balanceExpanded);
  // Unfolds like every region that opens (utils/collapse.ts) instead of snapping (#1508).
  if (state.balanceExpanded) void expandIn(details);
  budgetMod._container?.querySelector('#budget-balance-more')?.setAttribute('aria-expanded', state.balanceExpanded ? 'true' : 'false');
}

export function renderCategoryBars(byCategory: CategoryRow[]): Markup[] {
  const blocks = categoryBlocks(byCategory);
  const leadKind = chartLeadKind(blocks);
  // DIE KATEGORIE TRAEGT IHRE FARBE (Critique 2026-10-16, D9): dieselbe wie
  // im Plan und in der Statistik (utils/budget-category-colors.ts), statt
  // aller Ausgabenbalken im Modulton.
  const colors = categoryColors(byCategory as Array<{ category: string; expenses: number }>);

  return CHART_BLOCKS.filter(({ kind }) => blocks[kind].length).map(({ kind, labelKey }) => {
    const rows = blocks[kind];
    // DAS EIGENE MAXIMUM DES BLOCKS (siehe categoryBlocks).
    const max = Math.max(...rows.map((r) => Math.abs(r.amount)), 1);
    const total = blockTotal(rows);
    const titleId = `budget-chart-${kind}-title`;
    const lead = kind === leadKind;
    return html`
      <section class="budget-chart-block budget-chart-block--${kind}${lead ? ' budget-chart-block--lead' : ''}" aria-labelledby="${titleId}">
        <h3 class="budget-chart-block__title" id="${titleId}">
          <span>${t(labelKey)}</span>
          <span class="budget-chart-block__total">${blockAmountText(blockTotal(rows), kind)}</span>
        </h3>
        <div class="budget-chart-block__rows">
          ${rows.map((r, i) => {
            /* DER ANTEIL IST DER ANTEIL. Hier stand einmal
             * `Math.max(6, Math.round(rawPct))`: ein Boden gegen „wirkt leer",
             * der vier Kategorien mit dem 9,4-Fachen Abstand gleich lang
             * zeichnete (Critique 2026-08-13). Sichtbar bleibt der Zwerg als
             * LAENGE im CSS (der Stummel am Bahnanfang), nicht als Anteil. */
            const scale = Math.abs(r.amount) / max;
            const label = categoryLabel(r.category);

            /* GEDRUECKT HEISST: DANACH WIRD GEFILTERT. Der Filter kennt nur die
             * Kategorie, nicht die Richtung (visibleEntries) - eine Kategorie
             * mit Einnahmen UND Ausgaben steht in beiden Bloecken, und nach
             * einem Tipp zeigt die Liste beide. Zwei gedrueckte Balken sind
             * dann die Wahrheit, kein Versehen. `data-category-kind` sagt nur,
             * WELCHER der beiden getippt wurde: dort bleibt der Fokus. */
            const selected = state.categoryFilter === r.category;
            return html`
            <button
              type="button"
              class="budget-bar-row${lead && i < CHART_LEAD ? ' budget-bar-row--lead' : ''}${selected ? ' is-category-selected' : ''}"
              data-category-filter="${r.category}"
              data-category-kind="${kind}"
              aria-pressed="${selected ? 'true' : 'false'}"
              >
              <span class="budget-bar-row__label" title="${label}">${label}</span>
              <span class="budget-bar-row__track" style="--bar-visible:${r.amount !== 0 ? 1 : 0}${kind === 'expenses' && categoryColor(colors, r.category) ? `;--bar-fill:${categoryColor(colors, r.category)}` : ''}">
                <span class="budget-bar-row__fill budget-bar-row__fill--${kind}" style="--bar-scale:${scale.toFixed(4)}" ${optionalAttr('data-texture', kind === 'expenses' ? categoryTexture(colors, r.category) || '' : '')} data-bar-key="${kind}:${String(r.category)}"></span>
              </span>
              <span class="budget-bar-row__amount">${blockAmountText(r.amount, kind)}${kind === 'expenses' ? categoryShare(r.amount, total) : nothing}</span>
            </button>`;
          })}
        </div>
      </section>`;
  });
}

function subcategoryRows(category: string, entries: BudgetEntry[]): Markup[] | null {
  const groups = new Map<string, BudgetEntry[]>();

  for (const entry of entries) {
    if (entry.category !== category) continue;

    // Masked rows must not reveal their subcategory.
    const key = entry.details_hidden ? '' : (entry.subcategory ?? '');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(entry);
  }

  if (groups.size < 2) return null;

  const rows = [...groups.entries()].map(([key, items]) => {
    const amount = items.reduce(
      (sum: number, entry: BudgetEntry) => sum + (entry.is_pending ? 0 : Number(entry.amount) || 0),
      0
    );
    const label = key
      ? subcategoryLabel(key)
      : t('budget.withoutSubcategory');

    return { key, items, amount, label };
  });

  rows.sort((a, b) => {
    if (!a.key) return 1;
    if (!b.key) return -1;
    const known = getSubcategories(category).map((item: { key: string }) => item.key);
    return known.indexOf(a.key) - known.indexOf(b.key);
  });

  const kind = expenseCategories().find(c => c.key === category) ? 'expenses' : 'income';

  const categoryTotal = rows.reduce(
    (total, row) => total + Math.abs(row.amount),
    0
  );
  // Die Unterkategorien tragen die Farbe ihrer Kategorie (D9).
  const parentColors = categoryColors(state.summary?.byCategory);
  const parentFill = kind === 'expenses' ? categoryColor(parentColors, category) : null;
  const parentTexture = kind === 'expenses' ? categoryTexture(parentColors, category) : null;
  return rows.map((row) => {
    const selected = state.subcategoryFilter?.category === category
      && state.subcategoryFilter!.key === row.key;
    const scale = (Math.abs(row.amount) / (categoryTotal || 1)).toFixed(4);
    return html`
      <button type="button"
              class="budget-bar-row${selected ? ' is-category-selected' : ''}"
              data-subcategory-category="${category}"
              data-subcategory-filter="${row.key}"
              aria-pressed="${selected ? 'true' : 'false'}">
        <span class="budget-bar-row__label">${row.label}</span>
        <span class="budget-bar-row__track" ${optionalAttr('style', parentFill ? `--bar-fill:${parentFill}` : '')}>
          <span class="budget-bar-row__fill budget-bar-row__fill--${kind}"
                style="--bar-scale:${scale}" ${optionalAttr('data-texture', parentTexture || '')}></span>
        </span>
        <span class="budget-bar-row__amount">
          ${amountByRole(row.amount, 'flow', { currency: viewCurrency() }).text}${kind === 'expenses' && row.amount !== 0 ? categoryShare(row.amount, categoryTotal) : nothing}
        </span>
      </button>`;
  });
}

export function renderSubcategoryBreakdowns(): Markup {
  if (!state.categoryFilter) return nothing;

  const entries = visibleEntries({ ignoreSubcategory: true });

  const category = state.categoryFilter;
  const rows = subcategoryRows(category, entries);
  const total = entries
    .filter((entry) => entry.category === category)
    .reduce((sum: number, entry: BudgetEntry) => sum + (entry.is_pending ? 0 : Number(entry.amount) || 0), 0);
  const titleId = `budget-subcategory-${category}`;

  return rows
    ? html`<section class="budget-subcategory-breakdown-row"
                aria-labelledby="${titleId}">
          <h3 class="budget-chart-block__title" id="${titleId}">
            <span>${categoryLabel(category)}</span>
            <span class="budget-chart-block__total">${amountByRole(total, 'total', { currency: viewCurrency() }).text}</span>
          </h3>
          <div class="budget-chart-block__rows">
            ${rows}
          </div>
        </section>`
    : nothing;
}

/**
 * Rendert eine Trend-Zeile im Vergleich zum Vormonat (Critique 2026-08-10, P0):
 * PFEIL und Vorzeichen zeigen die Richtung der Zahl auf der Karte. Die Karten
 * zeigen Beträge („die Richtung steht im Label"), also rechnet auch das Delta
 * im Betragsraum - vorher lief es über die signierte Rohsumme, und „-954 €
 * ggü. Jul" unter „Ausgaben 3.000 €" behauptete weniger Ausgaben, wo 954 €
 * mehr ausgegeben wurden.
 *
 * KEINE VALENZFARBE (Critique R21, D8). Bis dahin faerbte `betterWhen` das
 * Delta: mehr Ausgaben rot, weniger gruen. Eine Veraenderung ist aber keine
 * Warnung - gestiegene Ausgaben bei 25 von 80 € Plan lasen sich als Alarm,
 * und ein echter (ueberschrittener Plan, Konto im Minus) hob sich nicht mehr
 * ab. Die Zeile steht in der Sekundaerfarbe; Vorzeichen und Pfeil sagen die
 * Richtung (DESIGN.md „Rot ist eine Warnung").
 * @param {number} current   Aktueller Wert (im Anzeigeraum der Karte)
 * @param {number} prev      Vormonatswert (im selben Raum)
 * @param {string} prevLabel Kurzname des Vormonats (z.B. "Mär")
 */
export function renderTrend(current: number, prev: number, prevLabel: string): Markup {
  // Auf die Waehrung gerundet (Critique R19, roundToCurrency): die feste
  // Schwelle 0,005 kannte nur Waehrungen mit zwei Nachkommastellen.
  // Der Vergleich steht in derselben Waehrung wie die Karte darueber (#2302).
  const delta = roundToCurrency(current - prev, viewCurrency());
  if (delta === 0) {
    return trendTemplate({ delta: 0, text: t('budget.trendNeutral', { month: prevLabel }), icon: false });
  }
  // Rolle `flow`: eine Veränderung gegenüber dem Vormonat trägt immer ein
  // Vorzeichen, aus demselben Zahlformat wie die Buchungen selbst. Den Pfeil
  // setzt utils/metric-card.ts; ohne `betterWhen` bleibt die Farbe neutral.
  const deltaText = amountByRole(delta, 'flow', { currency: viewCurrency() }).text;
  return trendTemplate({ delta, text: t('budget.trendDelta', { amount: deltaText, month: prevLabel }) });
}
