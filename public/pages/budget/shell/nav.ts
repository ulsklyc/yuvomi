/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { wireTablist } from '/utils/tablist.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { t, formatMonthYear } from '/i18n.js';
import { html } from 'lit-html';
import { foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { periodStepperHtml, syncPeriodReset, swapPeriod, periodArrowKeys, wirePeriodArrowKeys } from '/utils/period-stepper.ts';
import { swapContent } from '/utils/content-swap.ts';
import { wirePeriodSwipe } from '/utils/period-swipe.ts';
import { openNewSplitExpense } from '/pages/split-expenses/index.ts';
import { openSubscriptionModal } from '/pages/subscriptions/index.ts';
import { openAddPlan } from '../plans.ts';
import { todayKey } from '/shared/date.ts';
import { findPageFab } from '/utils/fab.ts';
import { state, budgetMod, budgetHooks } from '../state.ts';
import { tabCaps, writeTabToUrl } from '../tabs.ts';
import { readOnly } from '../read-only.ts';
import { currentMonth, stepAnchor, addMonths, anchorForMonth, reportPeriodLabel, formatMonthLabel, monthOfDay, periodRangeText, reportRangeText } from '../format.ts';
import { loadMonth, requestedMonth, reloadMonth } from '../data.ts';
import { menuRadio } from '../views/ledger-tools.ts';
import { openLoanModal } from '../dialogs/loan-save.ts';
import { openBudgetModal } from '../dialogs/entry-form.ts';
import { openAccountModal } from '../dialogs/account.ts';
import type { BudgetPageState } from '../types.ts';

type TargetEvent = Event & { target: any; currentTarget: any };

// --------------------------------------------------------
// Entry Point
// --------------------------------------------------------

/**
 * Der Zeitraum-Kopf: zurueck, Wert, vor - und dahinter der Reset. „Aktuell"
 * ist ein Reset, kein Navigationsschritt: hinter dem Stepper statt zwischen
 * Pfeil und Wert. Seit #1164 ist das die Regel fuer alle drei Zeitraum-Koepfe
 * (Kalender, Wochenplan, Budget). Als eigener Baustein, damit der
 * Verhaltenstest die GERENDERTE Reihenfolge prueft (test-budget-ui.js),
 * statt Quelltext zu lesen.
 */
export function monthNav(): Markup {
  // Markup und Reihenfolge kommen aus dem EINEN Baustein (utils/period-stepper.ts).
  // Links/Rechts blaettern am Stepper (wirePeriodArrowKeys); die Knoepfe sagen es an.
  const keys = periodArrowKeys();
  return html`${foreign(periodStepperHtml({
    prev: { id: 'budget-prev', label: t('budget.prevMonth'), keys: keys.prev },
    value: { id: 'budget-label', className: 'budget-nav__label', live: true },
    next: { id: 'budget-next', label: t('budget.nextMonth'), keys: keys.next },
    reset: { id: 'budget-today', className: 'budget-nav__today', label: t('budget.currentMonth') },
  }))}
          ${statsRangeMenu()}
          <span class="budget-nav__note" id="budget-period-note" hidden></span>
  `;
}

const STATS_RANGES = ['week', 'month', 'year'];
const STATS_RANGE_LABELS: Record<string, string> = { week: 'budget.statsRangeWeek', month: 'budget.statsRangeMonth', year: 'budget.statsRangeYear' };

/**
 * DER BEREICH DER STATISTIK IST EINE WAHL AM ZEITRAUM (Critique R24
 * G4-Budget-P2-5). Die Statistik hatte zwei Zeitsteuerungen: den Stepper
 * "Oktober 2026" im Kopf UND darunter ein Segment Woche/Monat/Jahr. Jetzt
 * steht der Bereich direkt am Wert des Steppers ("Oktober 2026 | Monat ⌄"),
 * als Menue mit Haken wie die Sortierungen des Moduls; das Segment im Reiter
 * entfaellt. Nur auf dem Reiter mit Bereichen (TAB_CAPS.range) sichtbar.
 * Am Telefon teilen sich Titel und Stepper die Kopfzeile ohne Platz fuer die
 * Wahl ("B..." neben "Okt. 2026 ⌄" gemessen): dort hat dasselbe Menue einen
 * zweiten Ausloeser als erste Zeile der Statistik (budget/stats.ts), je
 * Breite steht genau einer - dasselbe Muster wie das Gruppenmenue der
 * Aufteilung (popover-menu.js richtet sich am sichtbaren aus).
 */
function statsRangeMenu(): Markup {
  const range = state.range ?? 'month';
  return html`
          <span class="budget-nav__range" id="budget-range-slot" hidden>
            <button type="button" class="btn btn--secondary btn--sm budget-nav__range-trigger popover-menu__trigger" id="budget-range-trigger"
                    popovertarget="budget-range-menu" aria-haspopup="menu" aria-expanded="false"
                    aria-label="${t('budget.statsRangeLabel')}: ${t(STATS_RANGE_LABELS[range])}">
              <span class="budget-range-value" id="budget-range-value">${t(STATS_RANGE_LABELS[range])}</span>
              <i data-lucide="chevron-down" class="icon-sm" aria-hidden="true"></i>
            </button>
            <div class="popover-menu budget-range-menu" id="budget-range-menu" popover role="menu" aria-label="${t('budget.statsRangeLabel')}">
              ${STATS_RANGES.map((id) => menuRadio({ on: range === id, attr: 'data-stats-range', value: id, label: t(STATS_RANGE_LABELS[id]) }))}
            </div>
          </span>`;
}

/** Bereich und Menue nach einem Wechsel nachziehen, ohne den Kopf neu zu bauen. */
export function syncStatsRange(): void {
  const trigger = budgetMod._container?.querySelector('#budget-range-trigger');
  if (!trigger) return;
  const label = t(STATS_RANGE_LABELS[state.range] ?? STATS_RANGE_LABELS.month);
  // Beide Ausloeser desselben Menues (Kopf und, am Telefon, die Zeile ueber
  // der Statistik) nennen denselben Bereich.
  for (const el of budgetMod._container!.querySelectorAll?.('.budget-nav__range-trigger') ?? [trigger]) {
    const value = el.querySelector?.('.budget-range-value');
    if (value) value.textContent = label;
    el.setAttribute?.('aria-label', `${t('budget.statsRangeLabel')}: ${label}`);
  }
  for (const item of budgetMod._container!.querySelectorAll?.<HTMLElement>('[data-stats-range]') ?? []) {
    const on = item.dataset.statsRange === state.range;
    item.setAttribute('aria-checked', String(on));
    item.querySelector('.popover-menu__item-check')?.classList.toggle('popover-menu__item-check--hidden', !on);
  }
}

/**
 * „Aktuell" erscheint nur, wenn der aktuelle Zeitraum nicht zu sehen ist -
 * dieselbe Sichtbarkeitsregel wie syncTodayButton() im Kalender (#1164).
 *
 * `.is-current` statt `hidden` (PR #1200 Review, Blocking 1): `hidden` nahm
 * die Box aus dem Fluss, `.budget-nav__label` daneben (`flex: 1`) wuchs in den
 * frei gewordenen Platz, und "›" ruckte um die Knopfbreite, sobald der Reset
 * erschien/verschwand - gemessen 11/11 ueber 33 Layouts, am schlimmsten von
 * allen drei Koepfen. `.is-current` (layout.css) blendet nur per `visibility`
 * aus, die Box bleibt im Fluss. `inert` nimmt Zeiger, Fokus und A11y-Baum.
 * War der Knopf fokussiert, holt sich der Fokus vorher einen Stepper daneben -
 * sonst faellt er auf `<body>` (`inert` blurred wie `display: none`).
 *
 * Laeuft NACH dem Tab-Block in updateTabs(): der entscheidet, ob der Tab
 * ueberhaupt Monatsnavigation traegt, hier wird nur verfeinert.
 *
 * „Zu sehen" heisst CONTAINMENT, nicht Ankergleichheit (Befund 4): auf den
 * Berichten ankert `anchorForMonth()` den laufenden Monat auf dem heutigen
 * Tag, jeden anderen auf dessen Ersten - `state.reportAnchor === todayKey()`
 * traf deshalb nur an einem einzigen Tag im Monat zu, obwohl der ganze Monat
 * "heute" enthaelt. `reportShowsToday()` prueft je Aufloesung den ANGEZEIGTEN
 * BEREICH (Jahr/Monat/Woche), genau wie `getRangeForView` es im Kalender tut.
 */
function reportShowsToday() {
  const today = todayKey();
  if (state.range === 'year') {
    return monthOfDay(state.reportAnchor).slice(0, 4) === monthOfDay(today).slice(0, 4);
  }
  if (state.range === 'month') {
    return monthOfDay(state.reportAnchor) === currentMonth();
  }
  // Woche: die Grenzen meldet der Server (onPeriod), erst dann ist Containment
  // pruefbar. Bis dahin (erster Bildaufbau) faellt es auf Ankergleichheit
  // zurueck - der Anker ist zu dem Zeitpunkt ohnehin `todayKey()` (state-Default).
  if (state.reportRangeFrom && state.reportRangeTo) {
    return today >= state.reportRangeFrom && today <= state.reportRangeTo;
  }
  return state.reportAnchor === today;
}

export function syncCurrentButton(root = budgetMod._container) {
  const btn = root?.querySelector('#budget-today');
  if (!btn) return;
  const caps = tabCaps();
  const isCurrent = !caps.month || (state.activeTab === 'reports'
    ? reportShowsToday()
    : state.month === currentMonth());
  // Verbergen, Fokus-Uebergabe und `inert`: die eine Regel in period-stepper.js.
  syncPeriodReset(root, { reset: '#budget-today', isCurrent, prev: '#budget-prev', next: '#budget-next' });
}

/**
 * Setzt zurueck, was an eine Sitzung mit dem Modul gebunden ist - beim Betreten
 * der Seite. Der Zustaendigen-Filter fehlte hier (#1593): er ueberlebte den
 * Seitenwechsel, und wer zurueckkam, sah eine gekuerzte Liste. Mit ihm faellt
 * der gemerkte Name, sonst beschriftete er den naechsten Chip.
 */
export function resetSessionFilters(target: BudgetPageState): void {
  target.accountFilterId = null;
  target.accountFilterFrom = null;
  target.categoryFilter = null;
  target.subcategoryFilter = null;
  target.responsibleFilterId = null;
  target.responsibleFilterCachedName = '';
  target.loanFilterId = null;
  target.loanStatusFilter = 'active';
  target.accountsShowArchived = false;
  // The search as well: it takes the month out of the head (#1505), and a visit starts with its month.
  target.ledgerQuery = '';
  target.ledgerResults = null;
  target.ledgerError = null;
  budgetMod._ledgerSeq += 1;
}

// --------------------------------------------------------
// Navigation
// --------------------------------------------------------

const bodyEl = (): HTMLElement => budgetMod._container!.querySelector<HTMLElement>('#budget-body')!;

// `swap: false` setzt der Wisch, der sein eigenes Hereingleiten mitbringt
// (utils/period-swipe.ts) - kein zweiter Uebergang darueber.
// Liefert, ob der Schritt GEZEICHNET hat: ein ueberholter laesst das alte
// Panel stehen, und der Wisch darf es dann nicht hereingleiten lassen.
export async function stepPeriod(dir: number, { swap = true }: { swap?: boolean } = {}): Promise<boolean> {
  if (state.activeTab === 'reports') {
    state.reportAnchor = stepAnchor(state.reportAnchor, state.range, dir);
    if (swap) swapPeriod(bodyEl(), dir, budgetHooks.renderBody!);
    else budgetHooks.renderBody!();
    return true;
  }
  // Vom ANGEFRAGTEN Monat aus: ein zweiter Klick, waehrend der erste laedt,
  // fuehrt einen Monat weiter als dieser, nicht noch einmal zum selben (#1781).
  // Ein ueberholter Schritt blendet nichts ein - das tut der, der ihn ueberholt hat.
  if (!await loadMonth(addMonths(requestedMonth(), dir))) return false;
  if (swap) swapPeriod(bodyEl(), dir, () => { budgetHooks.renderBody!(); updateLabel(); });
  else { budgetHooks.renderBody!(); updateLabel(); }
  return true;
}

/** "Aktuell": zurueck zum laufenden Zeitraum des Reiters. */
export async function jumpToCurrentPeriod(): Promise<void> {
  if (state.activeTab === 'reports') {
    // Containment statt Ankergleichheit (Befund 4, wie in reportShowsToday()):
    // ein Klick, waehrend der Anker schon im heutigen Bereich liegt, waere
    // sonst ein sichtbares No-Op, obwohl der Knopf `inert` sein sollte.
    if (reportShowsToday()) return;
    const back = todayKey() < state.reportAnchor ? -1 : 1;
    state.reportAnchor = todayKey();
    swapPeriod(bodyEl(), back, budgetHooks.renderBody!);
    return;
  }
  const m = currentMonth();
  // Gemessen am angefragten Monat (#1781): ist die Seite schon dorthin
  // unterwegs, ist der Klick erledigt; kommt sie von einem Schritt, der noch
  // laedt, zaehlt dessen Ziel fuer die Richtung.
  const from = requestedMonth();
  if (m === from) return;
  // 'YYYY-MM' vergleicht sich als Text: zurueck zum laufenden Monat oder vor.
  const back = m < from ? -1 : 1;
  if (!await loadMonth(m)) return;
  swapPeriod(bodyEl(), back, () => { budgetHooks.renderBody!(); updateLabel(); });
}

/**
 * Reiterwechsel. Eine Zeitachse ueber den Wechsel hinweg: der Monat aus dem
 * Budget-Tab wird zum Anker der Berichte und umgekehrt. Vorher hielt
 * budget-stats.js (heute budget/stats.ts) einen eigenen Anker, sodass ein im Budget gewaehlter Maerz in
 * den Berichten weiter als Juli erschien (Critique 2026-07-30, P1).
 *
 * GEMESSEN AM ANGEFRAGTEN MONAT (#1781). Wer "weiter" tippt und in die Berichte
 * wechselt, bevor der Monat da ist, nahm sonst den noch GEZEIGTEN als Anker mit
 * - und der Rueckweg lud genau den und nahm den Schritt zurueck.
 */
export async function changeTab(id: string, { direction = 0 }: { direction?: number } = {}): Promise<void> {
  const prev = state.activeTab;
  state.activeTab = id;
  writeTabToUrl(id);
  if (id === 'reports' && prev !== 'reports') {
    state.reportAnchor = anchorForMonth(requestedMonth());
  }
  // Nur der Reiterwechsel blendet (in Schrittrichtung der Leiste) - ein
  // Neuaufbau desselben Reiters (Filter, Speichern) nicht.
  swapContent(budgetMod._container!.querySelector('#budget-body'), budgetHooks.renderBody!, { direction });
  if (prev === 'reports' && id !== 'reports') {
    const ym = monthOfDay(state.reportAnchor);
    if (ym !== requestedMonth()) {
      await loadMonth(ym);
      if (state.activeTab === id) budgetHooks.renderBody!();
    }
  }
}

/**
 * Woche/Monat/Jahr der Statistik wechseln (Menue am Zeitraum, statsRangeMenu):
 * die Aufloesung gehoert dem Modul und ueberlebt den Reiterwechsel; der Inhalt
 * wechselt mit einer Blende ohne Richtung, Kopf und Menue ziehen nach.
 */
function changeStatsRange(range: string): void {
  if (!STATS_RANGES.includes(range)) return;
  state.range = range;
  syncStatsRange();
  if (state.activeTab === 'reports') swapContent(bodyEl(), budgetHooks.renderBody!);
}

export function wireNav(): void {
  // Bereich der Statistik am Zeitraum (Critique R24 G4-Budget-P2-5).
  budgetMod._container!.querySelector('#budget-range-menu')?.addEventListener('click', (e: TargetEvent) => {
    const item = e.target.closest('[data-stats-range]');
    if (!item) return;
    e.currentTarget.hidePopover?.();
    changeStatsRange(item.dataset.statsRange);
    // Der Fokus geht an den Ausloeser, der in dieser Breite steht.
    [...budgetMod._container!.querySelectorAll<HTMLElement>('.budget-nav__range-trigger')]
      .find((el) => el.getClientRects().length > 0)?.focus();
  });
  // EIN Stepper für alle Tabs mit Zeitbezug. Welche Achse er bewegt, sagt der
  // Tab: Budget und Plan rechnen in Monaten, die Berichte in ihrer gewählten
  // Auflösung. Vorher trugen die Berichte einen zweiten Stepper im Panel.
  // Der neue Zeitraum kommt von der Seite, zu der man blaettert (swapPeriod,
  // utils/period-stepper.ts) - vorher ein harter Schnitt.
  // WISCHEN BLAETTERT DEN ZEITRAUM WIE IM KALENDER (R17, Bewegung): auf den
  // Reitern mit Zeitachse (`TAB_CAPS.month`: Budget, Plan, Berichte) holt ein
  // waagerechter Wisch den naechsten bzw. vorigen Zeitraum - derselbe Stepper
  // wie die Pfeile, die der Weg fuer Tastatur und Maus bleiben. Senkrecht
  // gewinnt das Scrollen (Richtungssperre in period-swipe.js); eine Leiste,
  // die selbst waagerecht scrollt, und ein Eingabefeld behalten ihren Finger.
  // `#budget-body` ueberlebt jeden renderBody(); dem Finger folgt sein erstes
  // Kind, das Panel des Reiters.
  wirePeriodSwipe(bodyEl(), {
    enabled: () => Boolean(tabCaps().month) && !state.loadError,
    ignore: PERIOD_SWIPE_IGNORE,
    onStep: (step) => stepPeriod(step, { swap: false }),
  });
  budgetMod._container!.querySelector('#budget-prev')!.addEventListener('click', () => stepPeriod(-1));
  budgetMod._container!.querySelector('#budget-next')!.addEventListener('click', () => stepPeriod(1));
  budgetMod._container!.querySelector('#budget-today')!.addEventListener('click', jumpToCurrentPeriod);
  wirePeriodArrowKeys(budgetMod._container!.querySelector('#budget-prev')?.parentElement ?? null);
  // Ansichts-Scope (Mein Budget / Haushalt) — nur im personal-Modus vorhanden.
  // Dieselbe Verhaltensschicht wie die Haupt-Tabs: Roving-Tabindex ohne
  // Pfeiltasten wäre eine Tastaturfalle (nur ein Button per Tab erreichbar).
  budgetMod._scopeTablist = wireTablist(budgetMod._container!.querySelector<HTMLElement>('.budget-scope')!, {
    activeId: state.scope,
    onChange: async (id) => {
      state.scope = id;
      await reloadMonth();
      budgetHooks.renderBody!();
    },
  });
  // Die gleitende Auswahl-Kapsel (utils/segment-indicator.ts) - dieselbe
  // Bewegung wie jede Segment- und Tab-Leiste der App (Kanon, Runde 7 D8).
  // Beide Leisten leben im Kopf und ueberstehen jeden Tabwechsel; die Kapsel
  // folgt dem Aktiv-Wechsel von wireTablist selbst.
  const scopeBar = budgetMod._container!.querySelector<HTMLElement>('.budget-scope');
  if (scopeBar) attachSegmentIndicator(scopeBar);
  // Neu-Aktion je Tab - spiegelt TAB_CAPS.add. Tabs ohne Neu-Aktion (Berichte,
  // Aufteilung im Archiv) blenden den FAB aus, der Handler bleibt dort folgenlos.
  // Den FAB blendet CSS aus (html[data-module-readonly]); der Handler
  // bleibt trotzdem gesperrt - ausgeblendet ist nicht unerreichbar. Der
  // Plan-Zweig ruft openAddPlan() direkt; der Koerper des Plans traegt seit
  // R10 (L11) keinen eigenen Anlegen-Knopf mehr.
  const addHandler = () => {
    if (readOnly()) return;
    switch (state.activeTab) {
      case 'subscriptions':  openSubscriptionModal(); return;
      case 'plan':           openAddPlan(); return;
      case 'accounts':       openAccountModal(); return;
      case 'loans':          openLoanModal(); return;
      case 'split-expenses': openNewSplitExpense(); return;
      case 'reports':        return;
      default:               openBudgetModal({ mode: 'create' });
    }
  };
  findPageFab('fab-new-budget')!.addEventListener('click', addHandler);
  // Geteilte Tablist-Verhaltensschicht (Klick + Pfeiltasten/Home/End + Roving-
  // Tabindex + ARIA) — dieselbe Grammatik wie Rewards/Haushaltshilfe statt einer
  // modul-eigenen Nachbildung (utils/tablist.ts). wireTablist malt den aktiven
  // Tab (sub-tab--active/aria/tabindex); renderBody übernimmt nur noch den Inhalt.
  budgetMod._tablist = wireTablist(budgetMod._container!.querySelector<HTMLElement>('.budget-tabs')!, {
    activeId: state.activeTab,
    onChange: changeTab,
  });
  // Edge-Fade + Aktiver-Tab-in-Sicht übernimmt jetzt wireTablist zentral
  // (Audit A2-18: gleiche Affordanz für Budget, Haushaltshilfe, Rewards).
  attachSegmentIndicator(budgetMod._container!.querySelector<HTMLElement>('.budget-tabs')!);
  updateLabel();
}

export function updateLabel(): void {
  const lbl = budgetMod._container!.querySelector('#budget-label');
  if (!lbl) return;
  const reports = state.activeTab === 'reports';
  lbl.textContent = reports ? reportPeriodLabel() : formatMonthLabel(state.month);
  // Die Kurzform fuer die Titelzeile mobil (layout.css, `--period-inline`):
  // neben dem Large Title bleiben dem Label rund 96px, „September 2026"
  // braucht 128. Nur der Monat hat eine; Jahr und Woche stehen wie sie sind.
  const ym = reports ? (state.range === 'month' ? monthOfDay(state.reportAnchor) : null) : state.month;
  const [y, m] = ym ? ym.split('-') : [];
  lbl.setAttribute('data-short', ym ? formatMonthYear(y, m, { month: 'short' }) : lbl.textContent);
  // The days behind the name stand under it, off the calendar month (#2063).
  const range = reports ? reportRangeText() : periodRangeText(state.month);
  if (range) {
    const line = document.createElement('span');
    line.className = 'budget-nav__days';
    line.textContent = range;
    // The space keeps name and days two words where the label is read aloud.
    lbl.append(' ', line);
  }
}

// --------------------------------------------------------
// Body
// --------------------------------------------------------

/* Wo ein waagerechter Kontakt NICHT den Zeitraum blaettert: Leisten, die selbst
 * waagerecht scrollen (`.u-scroll-fade`: Chip- und Filterreihen), die
 * Diagrammflaeche der Berichte (`.budget-stats__points` - dort waehlt der
 * waagerechte Zug den Tag, wie ein Regler) und Eingabefelder. */
const PERIOD_SWIPE_IGNORE = '.u-scroll-fade, .budget-stats__points, input, textarea, select, [contenteditable]';
