import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { dateRangeText } from '/utils/date-format.ts';
import { conversionText } from '/utils/budget-conversion.ts';
import type { BudgetConversion } from '/utils/budget-conversion.ts';
import { budgetCategoryLabel, formatCurrency } from '../format.ts';
import { LIST_ROWS_TALL, TILE_PARTS, fillRows, listRowCap, tileSpan } from '../tile-grid.ts';
import { emptyRouteAction, widgetEmpty, widgetHeader } from '../tile-parts.ts';

interface BudgetTopExpense {
  category: string;
  categoryName?: string | null;
  amount: number;
}

/** The single top expense: the category and its amount come together or not at all. */
type BudgetTopExpenseSummary =
  | { topExpenseCategory?: null | undefined; topExpenseCategoryName?: string | null; topExpenseAmount?: number }
  | { topExpenseCategory: string; topExpenseCategoryName?: string | null; topExpenseAmount: number };

export type BudgetData = {
  income?: number | null;
  expenses?: number | null;
  balance?: number | null;
  entryCount?: number | null;
  savingsGoal?: number | null;
  /** The days summed, sent only when the budget month is not the calendar month (#2063). */
  period?: { from: string; to: string } | null;
  topExpenses?: BudgetTopExpense[] | null;
  /** Sent only when an account in another currency is in the month (#3785). */
  conversion?: BudgetConversion;
} & BudgetTopExpenseSummary;

// Sparziel-Fortschritt statt bloßer Sparquote, sobald ein Budgetplan-Sparziel
// gesetzt ist (#468). Ohne Ziel bleibt die bekannte Sparquoten-Zeile.
function renderBudgetSavings(budget: BudgetData | null | undefined, balance: number, income: number, savingsRate: number) {
  const goal = budget?.savingsGoal;
  if (goal && goal > 0) {
    const pct = Math.max(0, Math.min(100, Math.round((balance / goal) * 100)));
    const met = balance >= goal;
    const tone = met ? 'positive' : (balance < 0 ? 'negative' : 'neutral');
    return html`
      <div class="budget-widget__goal">
        <div class="budget-widget__goal-head">
          <span>${t('dashboard.savingsGoal')}</span>
          <strong class="budget-widget__goal-pct budget-widget__goal-pct--${tone}">${Math.round((balance / goal) * 100)}%</strong>
        </div>
        <div class="budget-widget__goal-track">
          <div class="budget-widget__goal-fill budget-widget__goal-fill--${tone}" style="--goal-scale:${pct / 100}"></div>
        </div>
      </div>`;
  }
  // OHNE SPARZIEL BEKOMMT DIE SPARQUOTE IHREN ZWEITEN KANAL.
  //
  // Sie stand als nackte Prozentzahl da - die einzige Kennzahl der Karte, die
  // eine Relation BEHAUPTET („45 % von was?"), ohne sie zu zeigen. Die Spur
  // zeigt den Monat als Ganzes: die Einnahmen sind die volle Breite, der
  // gefuellte Teil das Gesparte, der Rest das Ausgegebene. Damit tragen Zahl
  // und Flaeche dieselbe Aussage - und die Karte hat unter ihrer Kennzahl
  // endlich Substanz statt Luft.
  //
  // Die Spur ist `aria-hidden`: sie ist der ZWEITE Kanal fuer die Prozentzahl,
  // die unmittelbar darueber im Text steht. Ein eigenes Label wuerde dieselbe
  // Auskunft ein zweites Mal vorlesen. Ohne Einnahmen gibt es keinen Anteil,
  // den man zeigen koennte - dann bleibt die Zeile allein.
  //
  // Gefuellt wird auf die SPARQUOTE, nicht auf den Ausgabenanteil: die Flaeche
  // muss die Zahl zeigen, die neben ihr steht. Und sie wird bei 0 gekappt - eine
  // negative Quote (mehr ausgegeben als eingenommen) hat keine Balkenlaenge; das
  // sagt der rote Saldo darueber, nicht eine Spur, die rueckwaerts liefe.
  const savedShare = income > 0 ? Math.max(0, Math.min(1, balance / income)) : 0;
  return html`
    <div class="budget-widget__savings">
      <span>${t('dashboard.savingsRate')}</span>
      <strong>${income > 0 ? `${savingsRate}%` : '-'}</strong>
    </div>
    ${income > 0 ? html`
    <div class="budget-widget__share" aria-hidden="true">
      <span class="budget-widget__share-saved" style="--share-scale:${savedShare.toFixed(3)}"></span>
    </div>` : nothing}`;
}

/* DIE HOHE BUDGET-KACHEL FUELLT IHRE HOEHE MIT INHALT (Critique 2026-09-23).
 *
 * Als 1x2 bekommt die Karte die Hoehe zweier Rasterzeilen, ihr Inhalt reichte
 * fuer gut eine: gemessen ~90px leeres Band zwischen „Einnahmen/Ausgaben" und
 * der Fusszeile, die unten verankert ist (`margin-block-start: auto`, siehe
 * „Ueberschuessige Hoehe wird Atem" in dashboard.css). Atem war das nicht mehr,
 * sondern eine Luecke mitten in der Karte. Die hohe Fassung zeigt deshalb die
 * DREI groessten Ausgabenkategorien statt einer - dieselbe Frage („wohin ging
 * das Geld?"), vollstaendiger beantwortet, und genau die Hoehe, die fehlte.
 * Die flache Kachel behaelt ihre eine Zeile; mehr trueg sie nicht. */
const BUDGET_TOP_TALL = 3;

/* Die Zusatzzeilen der hohen Budget-Kachel (U14): weitere Kategorien, soweit
 * geladen (der Server liefert fuenf). Die flache Kachel nennt eine Kategorie in
 * einer Satzzeile - eine Liste wuerde sie erst durch Streckung, das ist kein
 * Mehr an Zeilen, sondern eine andere Form. */
function budgetTopFill(topCount: number, size: string) {
  return listRowCap(size) === LIST_ROWS_TALL ? fillRows(topCount, BUDGET_TOP_TALL) : 0;
}

function renderBudgetTopExpenses(budget: BudgetData | null | undefined, currency: string, size: string, fill = 0) {
  const cap = listRowCap(size) === LIST_ROWS_TALL ? BUDGET_TOP_TALL : 1;
  const rows = (Array.isArray(budget?.topExpenses) && budget.topExpenses.length
    ? budget.topExpenses
    : budget?.topExpenseCategory ? [{ category: budget.topExpenseCategory, categoryName: budget.topExpenseCategoryName, amount: budget.topExpenseAmount }] : [])
    .slice(0, cap + (cap > 1 ? fill : 0));
  if (!rows.length) return nothing;
  if (rows.length === 1) {
    return html`<div class="budget-widget__footer">${t('dashboard.topExpense')}: <strong>${budgetCategoryLabel(rows[0].category, rows[0].categoryName)}</strong> · ${formatCurrency(rows[0].amount, currency)}</div>`;
  }
  return html`
    <div class="budget-widget__footer budget-widget__top">
      <p class="budget-widget__top-title">${t('dashboard.topExpenses')}</p>
      <ul class="budget-widget__top-list">
        ${rows.map((row, index) => html`
        <li class="budget-widget__top-row" ?data-fill-row=${index >= cap}>
          <span>${budgetCategoryLabel(row.category, row.categoryName)}</span>
          <strong>${formatCurrency(row.amount, currency)}</strong>
        </li>`)}
      </ul>
    </div>`;
}

/* DIE BUDGET-KACHEL NENNT IHREN REITER (#1607). Das Budget merkt sich den
 * zuletzt offenen Reiter und zeigt ihn ohne `?tab=` wieder - richtig fuer die
 * Navigation, falsch fuer diese Kachel: wer zuletzt in der Statistik stand,
 * landete ueber „Eintrag hinzufuegen" auf einem Reiter ohne Anlegen. Kachel und
 * Kennzahl zeigen den Monat (Einnahmen, Ausgaben, Saldo), also fuehren ihre
 * Wege auf die Monatsuebersicht. */
const BUDGET_MONTH_ROUTE = '/budget?tab=budget';

export function renderBudgetWidget(budget: BudgetData | null | undefined, currency: string, size = '1x1') {
  const income = budget?.income || 0;
  const expenses = budget?.expenses || 0;
  const balance = budget?.balance || 0;
  const savingsRate = income > 0 ? Math.round((balance / income) * 100) : 0;
  const balanceTone = balance >= 0 ? 'positive' : 'negative';
  const hasData = (budget?.entryCount || 0) > 0;
  const topCount = (Array.isArray(budget?.topExpenses) && budget.topExpenses.length
    ? budget.topExpenses.length : budget?.topExpenseCategory ? 1 : 0);
  const conversion = conversionText(budget?.conversion);
  const fill = hasData ? budgetTopFill(topCount, size) : 0;
  const span = tileSpan((s: string, k = 0) => {
    if (!hasData) return { items: 0 };
    const n = Math.min(topCount, listRowCap(s) === LIST_ROWS_TALL ? BUDGET_TOP_TALL + k : 1);
    const savings = budget?.savingsGoal! > 0 ? TILE_PARTS.budgetGoal : income > 0 ? TILE_PARTS.budgetSavings : TILE_PARTS.budgetSavingsBare;
    const top = n === 0 ? 0 : n === 1 ? TILE_PARTS.budgetTopOne : TILE_PARTS.budgetTopList + n * TILE_PARTS.budgetTopRow - 4;
    return { body: TILE_PARTS.budgetPad + TILE_PARTS.budgetHeadline + savings + TILE_PARTS.budgetFlow + (conversion ? TILE_PARTS.budgetConversion : 0) + top };
  }, size, fill);

  if (!hasData) {
    return html`<div class="widget widget--budget" ${span}>
      ${widgetHeader('budget', t('nav.budget'), null, BUDGET_MONTH_ROUTE)}
      ${widgetEmpty(t('dashboard.noBudgetData'), emptyRouteAction(BUDGET_MONTH_ROUTE, t('common.add')), 'budget')}
    </div>`;
  }

  return html`<div class="widget widget--budget" ${span}>
    ${widgetHeader('budget', t('nav.budget'), null, BUDGET_MONTH_ROUTE)}
    <div class="budget-widget">
      <div class="budget-widget__headline">
        <span>${t('dashboard.monthlyBalance')}${budget?.period ? ` · ${dateRangeText(budget.period.from, budget.period.to)}` : ''}</span>
        <strong class="budget-widget__balance budget-widget__balance--${balanceTone}">${formatCurrency(balance, currency)}</strong>
      </div>
      ${renderBudgetSavings(budget, balance, income, savingsRate)}
      <div class="budget-widget__flow">
        <span class="budget-widget__flow-item budget-widget__flow-item--income">
          <span>${t('dashboard.monthlyIncome')}</span>
          <strong>${formatCurrency(income, currency)}</strong>
        </span>
        <span class="budget-widget__flow-item budget-widget__flow-item--expense">
          <span>${t('dashboard.monthlyExpenses')}</span>
          <strong>${formatCurrency(expenses, currency)}</strong>
        </span>
      </div>
      ${conversion ? html`<p class="budget-widget__conversion">${conversion}</p>` : nothing}
      ${renderBudgetTopExpenses(budget, currency, size, fill)}
    </div>
  </div>`;
}

// --------------------------------------------------------
// Kennzahlen-Widget (2x2-Kacheln, je eine Kachel = ein Sprungziel)
// --------------------------------------------------------

/* WARUM DAS EIN WIDGET IST UND KEIN FESTER BLOCK.
 *
 * Der Handoff entwirft eine feste Folge: Gruss, „Heute", Kacheln, Familie,
 * Wetter. `dashboard_widgets` speichert aber Auswahl UND Reihenfolge, seit #585
 * je Person - als fester Block waere entweder die Einstellung tot oder das
 * Raster braeche, sobald jemand ein Modul abwaehlt. Als Widget-Typ ordnet die
 * Kachelreihe sich ein, laesst sich verschieben, ausblenden und in der Groesse
 * aendern wie jede andere Kachel, und der Server brauchte dafuer keine Zeile:
 * normalizeWidgetConfig kennt Ids generisch und '2x2' steht laengst in
 * VALID_WIDGET_SIZES.
 *
 * UND WARUM ES .metric-card IST UND KEIN NEUER BAUSTEIN.
 * Der Entwurf beschreibt Surface, Radius 16, shadow-sm, Label 13/500 sekundaer,
 * Wert 20/700 tabular, Sub 12px - das ist Zeile fuer Zeile die Kennzahlkarte,
 * die seit v2.1.0 in panel.css steht und ueber einen Guard als die EINE Bauart
 * des Hauses festgehalten ist. Neu ist hier nur die Rolle: die Karte ist ein
 * Sprungziel und traegt deshalb ein Siegel im Kopf.
 */

/* Die Reihenfolge IST die Vorauswahl. Es gibt bewusst keine eigene Einstellung
 * dafuer: das Widget-System kennt bislang nur zeigen/verbergen/Groesse/Reihe,
 * und eine erste Pro-Widget-Option waere eine neue Schema-Achse, die danach
 * jedes Widget mitschleppt. Faellt ein Modul aus (abgeschaltet, kein Zugriff,
 * keine Daten), ruecken die hinteren Kandidaten nach - vier Kacheln bleiben
 * vier Kacheln, statt eine Luecke ins Raster zu reissen.
 *
 * DIE LISTE FUEHRTE MIT DENEN, DIE OHNEHIN DASTEHEN (Critique 2026-08-13, P1).
 * Gemessen im Standard-Layout bei 1440x900 waren alle vier Kacheln Echos:
 * „2.504 EUR Saldo" stand 800px neben dem Budget-Widget mit derselben Zahl,
 * „17 Tage / Tante Claire Becker" direkt ueber dem Geburtstage-Widget mit
 * demselben Namen, „23 Artikel" und „4 ueberfaellig" in den Cockpit-Zeilen.
 * Der erklaerte Zweck der Reihe ist das Gegenteil: ein Sprungziel fuer die
 * Module, von denen sonst NICHTS auf dem Schirm steht.
 *
 * Deshalb stehen die drei spezialisierten Module jetzt mit in der Liste. Sie
 * sind es, die im Standard-Layout kein eigenes Widget zeigen
 * (DEFAULT_HIDDEN_WIDGETS) - und genau deshalb gehoeren sie hierher. Wer sie
 * nicht nutzt, hat keine Daten und bekommt keine Kachel.
 *
 * DIE GETEILTEN AUSGABEN STEHEN DIREKT HINTER DEM BUDGET (Critique 2026-09-23).
 * Das Modul hatte kein Element auf der Uebersicht, und die Critique wollte
 * ausdruecklich eine Kennzahl, kein Widget - eine offene Forderung ist genau die
 * Art Zahl, fuer die diese Reihe da ist. Vor den Opt-in-Modulen, weil eine
 * Schuld eine Handlung verlangt und ein Punktestand nicht. Ausgeglichen gibt es
 * keine Kachel (siehe metricTileFor). */
/* KEIN SALDO IN DER REIHE (R21, Critique 2026-10-21, D5). Seit das
 * Budget-Widget in der Vorgabe aus ist (DEFAULT_HIDDEN_WIDGETS), waere sein
 * Kontostand hier nachgerueckt - die Regel oben holt ja genau das, was kein
 * eigenes Widget zeigt. Ein Kontostand ist aber keine Kennzahl fuer den
 * Morgen, sondern eine Auskunft, die man sich holt: er steht im Budget-Widget,
 * wer es einblendet. Die offene Forderung der geteilten Ausgaben bleibt - sie
 * verlangt eine Handlung, wie eine ueberfaellige Aufgabe. */
export const METRIC_TILE_ORDER = ['tasks', 'shopping', 'split-expenses', 'birthdays', 'meals', 'notes', 'rewards', 'health', 'housekeeping'];
export const METRIC_TILE_COUNT = 4;
