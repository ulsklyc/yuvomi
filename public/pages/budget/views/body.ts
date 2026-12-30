/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { stagger } from '/utils/stagger.ts';
import { vibrate } from '/utils/tactile.ts';
import { growBars } from '/utils/chart-motion.ts';
import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { dateRangeText, withBudgetRange } from '/utils/date-format.ts';
import { budgetStartDayOf } from '/shared/budget-period.ts';
import { foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { render as renderSplitExpenses, canAddSplitExpense } from '/pages/split-expenses/index.ts';
import { clearSubscriptionFilters, render as renderSubscriptions } from '/pages/subscriptions/index.ts';
import { renderStats } from '../stats.ts';
import { openImportDialog } from '../dialogs/import.ts';
import { renderPlans } from '../plans.ts';
import { leadCardClass } from '/utils/metric-card.ts';
import { normalizeLedgerSort } from '/utils/ledger-order.ts';
import { categoryColor, categoryTexture } from '/utils/budget-category-colors.ts';
import { findPageFab, setPageFabAction } from '/utils/fab.ts';
import { mountLoadError } from '/utils/empty-state.ts';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.ts';
import { EXPENSES_ONLY_KEY, LEDGER_SORT_KEY, GROUP_RESPONSIBLE_KEY, GROUP_DAY_KEY, GROUP_ACCOUNT_TYPE_KEY } from '../constants.ts';
import { state, budgetMod } from '../state.ts';
import { writeTabToUrl, tabCaps, searchingLedger, TAB_CAPS } from '../tabs.ts';
import { readOnly, READ_SAFE_ACTIONS } from '../read-only.ts';
import { categoryLabel, expenseCategories, categoryColors, getMonthName } from '../categories.ts';
import { viewCurrency, accountName } from '../accounts.ts';
import { conversionText, previousConversionText } from '/utils/budget-conversion.ts';
import { setHtml, formatAmount, isForecastMonth, amountByRole, transferSummary } from '../format.ts';
import { responsibleFilterLabel, toggleResponsibleFilter } from '../responsible.ts';
import { watchAsideFit } from '../shell/fit.ts';
import { reloadMonth, loadBudgetMeta, reportMetaError, loadAccounts, findEntry } from '../data.ts';
import { ledgerSortNote, listToolsMenu } from './ledger-tools.ts';
import { statementCreditLimit, ledgerStatusText, renderEntries, runLedgerSearch, togglePlanned, categoryFilterLabel } from './ledger.ts';
import { renderTrend, categoryBlocks, balanceGlance, chartIncomeLine, chartHasMore, chartMoreLabel, chartSummary, renderCategoryBars, renderSubcategoryBreakdowns, toggleCategoryChart, toggleBalanceDetails } from './overview.ts';
import { openConfirmBookingModal } from '../entry-actions.ts';
import { openBudgetModal } from '../dialogs/entry-form.ts';
import { openEntryReadView } from '../dialogs/entry-read.ts';
import { openCategoryManager } from '../dialogs/category-manager.ts';
import { renderAccountsPage, wireAccountsPage } from './accounts.ts';
import { renderLoansPage, wireLoansPage } from './loans.ts';
import { updateLabel, syncCurrentButton, syncStatsRange } from '../shell/nav.ts';

/**
 * The statistics or the plan answered for other days than the page reckons with:
 * the start day has changed since it was opened (#2063). The head follows, and
 * the month behind the other tabs is read again.
 */
function followPeriod(period: { from: string }) {
  const startDay = budgetStartDayOf(period);
  if (startDay == null || startDay === state.budgetMonthStart) return;
  state.budgetMonthStart = startDay;
  updateLabel();
  syncCurrentButton();
  // This load overtakes a step or a tab change still under way, so it draws for
  // them, on every tab that shows the month. The start day is settled by then.
  void reloadMonth().then((loaded) => { if (loaded && ['budget', 'plan', 'loans'].includes(state.activeTab)) renderBody(); });
}

/**
 * A step in the shared expenses booked or removed a budget entry (#3997). Their tab stays as it
 * is; who has gone on to one that shows the month by the time the answers are in sees them.
 * A load that was overtaken draws nothing; the accounts can overtake it with a month of their own.
 */
function followSplitBooking() {
  void Promise.all([reloadMonth(), loadAccounts()]).then(([loaded, monthCame]) => { if ((loaded || monthCame) && ['budget', 'plan', 'loans'].includes(state.activeTab)) renderBody(); });
}

export function renderBody() {
  const body = budgetMod._container!.querySelector('#budget-body');
  if (!body) return;
  watchAsideFit(null);
  updateLabel();

  // Vor jedem Tab-Zweig: nach einem Ladefehler sind Eintraege UND Summen leer,
  // und ohne diese Pruefung gewinnt der Leer-Zweig. Der Wiederholen-Weg laedt
  // den Monat neu und rendert danach denselben Tab.
  if (state.loadError) {
    updateTabs();
    setHtml(body, html`<div class="budget-tab-panel page-scrollport" data-scroll-port="budget" id="budget-error-panel"></div>`);
    mountLoadError(body.querySelector<HTMLElement>('#budget-error-panel')!, {
      title: t('budget.loadError'),
      description: t('common.loadErrorDescription'),
      error: state.loadError,
      retryLabel: t('common.retry'),
      onRetry: async () => {
        await Promise.all([reloadMonth(), state.metaError ? loadBudgetMeta() : null]);
        renderBody();
        reportMetaError();
      },
    });
    return;
  }

  const s    = state.summary!;
  const p    = state.prevSummary;
  updateTabs();
  if (renderSideTab(body)) return;

  // Reines Ausgaben-Tracking (keine Einnahmen im Monat): balance = -Ausgaben ist eine
  // Tautologie, die prominente rote Zahl liest sich als „ich bin im Minus" (#504).
  // Dann neutral färben; der Saldo-Trend ist ohne echten Saldo ebenfalls ohne Aussage
  // und entfällt. Sobald Einnahmen existieren, bleibt alles beim Alten (rot = echte
  // Mehrausgabe, grün = Überschuss).
  const balanceNeutral = s.income === 0 && s.balance < 0;
  const balanceClass = balanceNeutral
    ? 'metric-card--balance-neutral'
    : s.balance >= 0
      ? 'metric-card--balance-positive'
      : 'metric-card--balance-negative';
  // Der Monatsname selbst, nicht das erste Wort des Labels: wo die Sprache das
  // Jahr voranstellt ("2026년 10월"), waere das erste Wort das Jahr (#1607).
  // Off the calendar month its days stand beside the name (#2063).
  const prevLabel = p ? withBudgetRange(getMonthName(parseInt(p.month.split('-')[1], 10) - 1).slice(0, 3), p.month, state.budgetMonthStart) : '';

  /* EIN MONAT, DER NOCH KOMMT, IST EINE PROGNOSE (Critique 2026-09-25). Seine
   * Buchungen sind Serien, die der Server beim Aufruf fuer den Monat anlegt -
   * gezaehlt wie gebuchtes Geld, aber keine davon ist passiert. Der Saldo stand
   * gruen da wie ein Fakt („Saldo 3.498,53 €"). Der Client braucht dafuer
   * keine Server-Angabe: jede Buchung eines spaeteren Monats liegt nach heute.
   * Der Titel sagt es als Text, der Saldo verliert den Ton der Tatsache. */
  const forecast = isForecastMonth(state.month);
  const balanceTone = forecast ? 'metric-card--forecast' : balanceClass;

  // Erwartete Buchungen stecken in keiner der drei Karten (#637). Ohne diese
  // Zeile verschwaende das Geld zwischen zwei Monatsansichten: die Buchung steht
  // in der Liste, taucht aber in keiner Summe auf, und niemand koennte sagen,
  // um wie viel die Uebersicht deshalb daneben liegt.
  const pendingTotal = (s.pending?.income || 0) + (s.pending?.expenses || 0);
  const pendingNote = s.pending?.count
    ? html`<p class="budget-pending-note">
         <i data-lucide="clock" class="icon-sm" aria-hidden="true"></i>
         <span>${t('budget.pendingSummary', {
           count: s.pending.count,
           amount: amountByRole(pendingTotal, 'flow', { currency: viewCurrency() }).text,
         })}</span>
       </p>`
    : nothing;

  // Summed over accounts in other currencies: at which rates, and what is missing (#3785).
  const conversion = conversionText(s.conversion);
  const conversionNote = conversion
    ? html`<p class="budget-conversion-note">${conversion}</p>` : nothing;
  const previousConversion = p ? previousConversionText(p.conversion, prevLabel, s.conversion) : '';
  const previousConversionNote = previousConversion
    ? html`<p class="budget-conversion-note">${previousConversion}</p>` : nothing;
  // The expected payments have a total and a gap of their own; the same sentence stands once.
  const pendingConversion = s.pending?.count ? conversionText(s.pending.conversion) : '';
  const pendingConversionNote = pendingConversion && pendingConversion !== conversion
    ? html`<p class="budget-conversion-note">${pendingConversion}</p>` : nothing;

  // „Nur Ausgaben" (#504): Einnahmen- und Saldo-Karte entfallen ganz, die Ausgaben-
  // Karte trägt die Zeile allein. Wer ausschließlich Ausgaben erfasst, sieht so keinen
  // (neutralen) Saldo und keine Dauer-Null bei den Einnahmen. Liste, Diagramm und
  // CSV-Export bleiben unberührt - der Umschalter fokussiert nur die Zusammenfassung.
  const expensesOnly = state.expensesOnly;
  // Rolle `total`: die Richtung steht im Label („Einnahmen", „Ausgaben"), nicht
  // im Vorzeichen. Das frühere Math.abs stand nur bei den Ausgaben und war damit
  // eine stille Ausnahme - jetzt ist es die Rolle, die für beide Karten gilt.
  const incomeCard = html`
      <div class="metric-card metric-card--income">
        <div class="metric-card__label">${t('budget.income')}</div>
        <div class="metric-card__value">${amountByRole(s.income, 'total', { currency: viewCurrency() }).text}</div>
        ${p ? renderTrend(s.income, p.income, prevLabel) : nothing}
      </div>`;
  // Ausgaben-Trend im Betragsraum (Math.abs), wie die Zahl auf der Karte:
  // die API liefert expenses signiert negativ, aber „+954 € ggü. Jul" muss
  // hier „954 € mehr ausgegeben" heißen.
  const expensesCard = html`
      <div class="metric-card metric-card--expenses">
        <div class="metric-card__label">${t('budget.expenses')}</div>
        <div class="metric-card__value">${amountByRole(s.expenses, 'total', { currency: viewCurrency() }).text}</div>
        ${p ? renderTrend(Math.abs(s.expenses), Math.abs(p.expenses), prevLabel) : nothing}
      </div>`;
  // Rolle `balance`: hier trägt die Zahl selbst die Richtung.
  // DER SALDO FUEHRT (Critique R18): eine Display-Stufe in der Seitenleiste,
  // Einnahmen und Ausgaben eine Stufe leiser (panel.css `.metric-card--lead`).
  const balanceCard = html`
      <div class="metric-card budget-balance-card ${balanceTone} ${(leadCardClass as (value: string) => string)(amountByRole(s.balance, 'balance', { currency: viewCurrency() }).text)}">
        <div class="metric-card__label">${t('budget.balance')}</div>
        <div class="metric-card__value">${amountByRole(s.balance, 'balance', { currency: viewCurrency() }).text}</div>
        ${p && !balanceNeutral ? renderTrend(s.balance, p.balance, prevLabel) : nothing}
      </div>`;

  const chartBlocks = categoryBlocks(s.byCategory);
  /* EIN LEERER MONAT HAT KEINE BILANZ (Critique 2026-09-25). Dreimal „0,00 €"
   * in 28px ueber einem Leerzustand, der drei Saetze stapelte, war der lauteste
   * Teil einer Seite ohne Inhalt. Ohne Buchung und ohne erwartete Buchung
   * entfaellt die Seitenleiste ganz; der Leerzustand spricht allein. */
  const monthEmpty = !state.entries.length && !s.income && !s.expenses && !s.pending?.count;
  setHtml(body, html`
    <div class="budget-tab-panel page-scrollport budget-tab-panel--budget" data-scroll-port="budget">
    <!-- EIN Scrollport (das Panel). Ab ~960px Container zwei Spalten: links die
         Buchungen als Hauptinhalt, rechts Bilanz und Kategorien, sticky. Die
         Seitenleiste steht im Markup VORN, damit Lese- und Tab-Reihenfolge
         einspaltig dieselbe bleibt (Bilanz, Kategorien, Buchungen). -->
    <div class="budget-overview">
    ${monthEmpty ? nothing : html`<div class="budget-overview__aside" ?hidden=${searchingLedger()}>
    ${balanceGlance(s, { expensesOnly, forecast, balanceTone })}
    <div class="budget-balance-details${state.balanceExpanded ? ' is-expanded' : ''}" id="budget-balance-details">
    <!-- Kopfzeile der Bilanz: Titel links, "Nur Ausgaben" rechts - der
         Umschalter wirkt nur auf die Karten darunter und steht deshalb in
         deren Kopf statt in einer eigenen Zeile ueber der Seite. -->
    <div class="budget-summary-head">
      <h2 class="u-section-title" id="budget-summary-title">${t(forecast ? 'budget.summaryTitleForecast' : 'budget.summaryTitle')}</h2>
      ${/* DER GETEILTE CHIP (R22, D9): bis dahin eine eigene 32px-Pille mit
           12px-Schrift neben der 40px hohen Werkzeugzeile des Journals
           (Suche, Mehr). `.filter-chip--sm` ist am Zeiger 40, am Finger 48px
           hoch - eine Hoehe je Zeile (D8) - und traegt den Aktivzustand der
           Chipreihen. */ nothing}
      <button class="filter-chip filter-chip--sm budget-expenses-toggle${expensesOnly ? ' filter-chip--active' : ''}"
              id="budget-expenses-only" type="button" role="switch"
              aria-checked="${expensesOnly ? 'true' : 'false'}"
              title="${t('budget.expensesOnlyHint')}">
        <i data-lucide="receipt" aria-hidden="true"></i>
        <span>${t('budget.expensesOnly')}</span>
      </button>
    </div>
    <!-- Zusammenfassung -->
    <div class="metric-grid${expensesOnly ? ' metric-grid--expenses-only' : ' metric-grid--led'}${state.budgetMonthStart === 1 ? '' : ' metric-grid--dated'}">
      ${expensesOnly ? expensesCard : [incomeCard, expensesCard, balanceCard]}
    </div>
    ${transferSummary(s)}
    </div>
    ${conversionNote}
    ${previousConversionNote}
    ${pendingNote}
    ${pendingConversionNote}

    <!-- Kategorie-Balken -->
    ${s.byCategory.length ? html`
    <div class="budget-chart-section${state.categoriesExpanded ? ' is-expanded' : ''}">
      <!-- Kopfzeile wie die der Bilanz: Titel links, das Aufklappen rechts -
           in der Zeile, die der Titel ohnehin belegt, statt als eigene
           Fusszeile unter den Balken. Unter dem Titel steht, solange der
           Einnahmen-Block eingeklappt ist, seine Summe (chartIncomeLine). -->
      <div class="budget-chart-head">
        <div class="budget-chart-head__text">
          <h2 class="budget-chart-section__title u-section-title">${t('budget.byCategory')}</h2>
          ${chartIncomeLine(chartBlocks)}
        </div>
        ${chartHasMore(chartBlocks) ? html`
        <button type="button" class="budget-chart-more" id="budget-chart-more"
                aria-expanded="${state.categoriesExpanded ? 'true' : 'false'}" aria-controls="budget-chart">
          <span class="budget-chart-more__label">${chartMoreLabel(s.byCategory.length)}</span>
          <i data-lucide="chevron-down" class="icon-sm budget-chart-more__icon" aria-hidden="true"></i>
        </button>` : nothing}
      </div>
      <p class="sr-only">${chartSummary(s.byCategory)}</p>
      <div class="budget-chart" id="budget-chart">
        ${renderCategoryBars(s.byCategory)}
      </div>
    </div>` : nothing}
    </div>`}

    <!-- Transaktionsliste -->
    <div class="budget-list-section">
      <div class="budget-list-header section-toolbar">
        <div class="budget-list-header__lead">
          <h2 class="budget-list-header__title u-section-title" tabindex="-1">${t('budget.transactions')}</h2>
          ${state.accountFilterId ? html`
          <button class="budget-account-chip" id="budget-clear-account-filter" type="button"
                  aria-label="${t('budget.clearAccountFilter')}">
            <i data-lucide="wallet" class="icon-sm" aria-hidden="true"></i>
            <span>${accountName(state.accountFilterId)}</span>
            <i data-lucide="x" class="icon-sm" aria-hidden="true"></i>
          </button>
          ${statementCreditLimit()}` : nothing}
          ${state.responsibleFilterId != null ? html`
          <button class="budget-account-chip" id="budget-clear-responsible-filter" type="button"
                  aria-label="${t('budget.clearResponsibleFilter')}">
            <i data-lucide="user-round" class="icon-sm" aria-hidden="true"></i>
            <span>${responsibleFilterLabel(state)}</span>
            <i data-lucide="x" class="icon-sm" aria-hidden="true"></i>
          </button>` : nothing}
          ${budgetChip()}
          ${ledgerSortNote()}
        </div>
        <!-- Suche im Hauptbuch (C6): das geteilte Feld im Kopf der Liste, die es
             filtert - mobil in seiner Icon-Form (layout.css, .section-toolbar),
             damit die erste Buchung nicht um eine Feldzeile nach unten rutscht.
             Es sucht in allen Monaten; die Statuszeile darunter sagt, wie viele. -->
        ${foreign(renderPageSearch({
    id: 'budget-ledger-search',
    label: t('budget.ledgerSearchLabel'),
    placeholder: t('budget.ledgerSearchPlaceholder'),
    value: state.ledgerQuery,
    clearLabel: t('common.searchClear'),
    className: 'budget-list-header__search',
  }))}
        <div class="budget-list-header__actions">${listToolsMenu()}</div>
      </div>
      <div class="budget-subcategory-breakdown" ?hidden=${searchingLedger()}>
        ${renderSubcategoryBreakdowns()}
      </div>
      <p class="budget-list-search__status" id="budget-ledger-status" role="status">${ledgerStatusText()}</p>
      <div class="budget-list" id="budget-list">
        ${renderEntries()}
      </div>
    </div>
    </div>
    </div>
  `);

  wireOverview(body);
}

/** Die Reiter neben der Monatsuebersicht: jeder zeichnet sein eigenes Panel. */
function renderSideTab(body: Element): boolean {
  if (state.activeTab === 'reports') {
    setHtml(body, html`<div class="budget-tab-panel page-scrollport budget-tab-panel--reports" data-scroll-port="budget" id="budget-reports-panel"></div>`);
    renderStats(body.querySelector('#budget-reports-panel'), {
      user: budgetMod._user, currency: state.currency,
      budgetMode: state.budgetMode, scope: state.scope,
      formatAmount, categoryLabel,
      // Die Katalog-Reihenfolge traegt die Farbe der Kategorie (R19).
      expenseCategoryKeys: expenseCategories().map((c: any) => c.key),
      // Zeitraum und Auflösung gehören dem Modul, nicht dem Panel: der Stepper
      // sitzt im geteilten Kopf, das Panel wählt nur noch die Auflösung.
      range: state.range,
      anchor: state.reportAnchor,
      // Der Leerzustand der Statistik legt von dort einen Eintrag an (R17);
      // bei `read` gibt es die Handlung nicht. Das Panel reicht den Zeitraum
      // mit, den es zeigt - der Dialog datiert den Eintrag dort hinein.
      onAddEntry: readOnly() ? null : (period: any) => openBudgetModal({ mode: 'create', period }),
      // Die Wochengrenzen kennt der Server; das Kopf-Label holt sie sich von dort
      // nach, statt die Wochenlogik ein zweites Mal im Client zu führen. Die
      // rohen Grenzen (reportRangeFrom/To) braucht reportShowsToday() für die
      // Containment-Prüfung von „Aktuell" bei Auflösung „Woche".
      onPeriod: ({ from, to }: { from: string; to: string }) => {
        state.reportPeriod = dateRangeText(from, to);
        state.reportRangeFrom = from;
        state.reportRangeTo   = to;
        if (state.range !== 'week') followPeriod({ from });
        else if (state.activeTab === 'reports') {
          updateLabel();
          syncCurrentButton();
        }
      },
    }).catch((err) => console.error('[Budget] stats render error:', err));
    return true;
  }
  if (state.activeTab === 'plan') {
    setHtml(body, html`<div class="budget-tab-panel page-scrollport budget-tab-panel--reading budget-tab-panel--plan" data-scroll-port="budget" id="budget-plan-panel"></div>`);
    renderPlans(body.querySelector('#budget-plan-panel'), {
      user: budgetMod._user, currency: state.currency, month: state.month,
      budgetMode: state.budgetMode, scope: state.scope,
      formatAmount, categoryLabel, onPeriod: followPeriod,
      expenseCategories: expenseCategories(),
      // Identitaetsfarbe je Kategorie wie in Uebersicht und Statistik (D9).
      categoryColor: (category: string) => categoryColor(categoryColors(state.summary?.byCategory), category),
      categoryTexture: (category: string) => categoryTexture(categoryColors(state.summary?.byCategory), category),
    }).catch((err) => console.error('[Budget] plans render error:', err));
    return true;
  }
  if (state.activeTab === 'loans') {
    setHtml(body, renderLoansPage());
    wireLoansPage();
    growBars(body, { selector: '.budget-loan-card__progress span', memo: 'budget-loans' });
    return true;
  }
  if (state.activeTab === 'accounts') {
    const paint = () => {
      setHtml(body, renderAccountsPage());
      wireAccountsPage();
    };
    paint(); // sofort aus dem State (beim Mount geladen)
    // Salden nach zwischenzeitlichen Einträgen frisch ziehen, ohne den Wechsel zu blockieren.
    // Haben sich dabei die Kurse bewegt, kam der Monat mit: wer inzwischen auf einem seiner Reiter ist, sieht ihn neu.
    void loadAccounts().then((monthCame) => {
      if (state.activeTab === 'accounts') paint();
      else if (monthCame && ['budget', 'plan', 'loans'].includes(state.activeTab)) renderBody();
    });
    return true;
  }
  if (state.activeTab === 'subscriptions') {
    setHtml(body, html`<div class="budget-tab-panel page-scrollport budget-tab-panel--subscriptions" data-scroll-port="budget" id="budget-subscriptions-panel"></div>`);
    renderSubscriptions(body.querySelector<HTMLElement>('#budget-subscriptions-panel')!, { user: budgetMod._user, budgetMonthStart: state.budgetMonthStart }).catch((err) => {
      console.error('[Budget] subscriptions render error:', err);
    });
    return true;
  }
  if (state.activeTab === 'split-expenses') {
    setHtml(body, html`<div class="budget-tab-panel page-scrollport budget-tab-panel--split-expenses" data-scroll-port="budget" id="budget-split-expenses-panel"></div>`);
    const panel = body.querySelector<HTMLElement>('#budget-split-expenses-panel')!;
    // Der Titel war bisher der Modulname („Geteilte Ausgaben") und die
    // Fehlermeldung stand darunter als Beschreibung - ein Leerzustand, der
    // aussieht, als sei nichts angelegt. Titel ist jetzt der Fehler selbst,
    // und es gibt einen Weg zurueck.
    const loadSplitExpenses = () => renderSplitExpenses(panel, { embedded: true, user: budgetMod._user, onAddableChange: syncAddAction, onBudgetEntriesChange: followSplitBooking })
      .catch((err) => {
        console.error('[Budget] split expenses render error:', err);
        mountLoadError(panel, {
          title: t('splitExpenses.loadError'),
          description: t('common.loadErrorDescription'),
          error: err,
          retryLabel: t('common.retry'),
          onRetry: loadSplitExpenses,
        });
      });
    loadSplitExpenses();
    return true;
  }
  return false;
}

/** Die Bedienung der Monatsuebersicht, nachdem renderBody() sie gezeichnet hat. */
function wireOverview(body: Element) {
  // Die Kategorie-Balken wachsen an ihren Wert (vom letzten gezeigten aus) -
  // ihre Transition lief nie, weil der Endwert schon im Markup steht (chart-motion.ts).
  growBars(body, { selector: '.budget-bar-row__fill', memo: 'budget-categories' });
  watchAsideFit(body.querySelector('.budget-tab-panel--budget'));
  const ledgerSearch = wirePageSearch(body, { id: 'budget-ledger-search', delay: 250, onQuery: runLedgerSearch });
  // Am Listenknoten, nicht am Treffer: paintLedger() tauscht nur den Inhalt.
  body.querySelector('#budget-list')?.addEventListener('click', (event: any) => {
    if (!event.target.closest('[data-budget-reset-search]')) return;
    ledgerSearch?.clear();
    runLedgerSearch('');
    ledgerSearch?.input?.focus();
  });
  budgetMod._container!.querySelector('#empty-cta-budget')?.addEventListener('click', () => {
    document.querySelector<HTMLElement>('.page-fab')?.click();
  });
  budgetMod._container!.querySelector('#budget-expenses-only')?.addEventListener('click', () => {
    state.expensesOnly = !state.expensesOnly;
    try { localStorage.setItem(EXPENSES_ONLY_KEY, state.expensesOnly ? '1' : '0'); } catch { /* Private-Mode: nur diese Sitzung */ }
    vibrate(10);
    renderBody();
  });
  budgetMod._container!.querySelector('#budget-chart-more')?.addEventListener('click', toggleCategoryChart);
  budgetMod._container!.querySelector('#budget-categories-more')?.addEventListener('click', toggleCategoryChart);
  budgetMod._container!.querySelector('#budget-balance-more')?.addEventListener('click', toggleBalanceDetails);
  budgetMod._container!.querySelector('#budget-manage-categories')?.addEventListener('click', openCategoryManager);
  budgetMod._container!.querySelector('#budget-import-csv')?.addEventListener('click', openImportDialog);
  budgetMod._container!.querySelector('#budget-clear-account-filter')?.addEventListener('click', async () => {
    const from = state.accountFilterFrom;
    state.accountFilterId = null;
    state.accountFilterFrom = null;
    // Aus dem Leseblatt eines Kontos gekommen: das x fuehrt in die Konten zurueck.
    if (from === 'accounts') {
      state.activeTab = 'accounts';
      budgetMod._tablist?.sync('accounts');
      writeTabToUrl('accounts');
    } else {
      await reloadMonth();
    }
    renderBody();
    if (from === 'accounts') budgetMod._container!.querySelector<HTMLElement>('#budget-body')?.focus();
  });
  // Sortierung und Konto aus dem Werkzeug-Menue des Listenkopfs (R19). Die
  // Sortierzeile oeffnet dasselbe Menue (wie bei den Darlehen: kein zweites
  // `popovertarget`, das Menue richtet sich am ersten Ausloeser aus).
  budgetMod._container!.querySelector('#budget-ledger-sort-note')?.addEventListener('click', () => {
    budgetMod._container!.querySelector<HTMLElement>('#budget-list-tools-menu')?.showPopover?.();
  });
  budgetMod._container!.querySelector('#budget-list-tools-menu')?.addEventListener('click', async (e: any) => {
    const sortItem = e.target.closest('[data-ledger-sort]');
    const accountItem = e.target.closest('[data-ledger-account]');
    if (!sortItem && !accountItem) return;
    if (sortItem) {
      state.ledgerSort = normalizeLedgerSort(sortItem.dataset.ledgerSort);
      try { localStorage.setItem(LEDGER_SORT_KEY, state.ledgerSort); } catch { /* Private-Mode: nur diese Sitzung */ }
    } else {
      const id = accountItem.dataset.ledgerAccount ? parseInt(accountItem.dataset.ledgerAccount, 10) : null;
      if (id === state.accountFilterId) return;
      // Aus dem Menue gewaehlt: das x am Chip bleibt in der Uebersicht.
      state.accountFilterFrom = null;
      state.accountFilterId = id;
      // Der Kontoauszug kommt vom Server (`account_id`), wie beim Drilldown.
      await reloadMonth();
    }
    renderBody();
    // Der Eintrag lag im Menue, das mit dem Neuaufbau verschwindet - der Fokus
    // geht an dessen Knopf zurueck statt auf <body>.
    budgetMod._container!.querySelector<HTMLElement>('.budget-list-tools')?.focus();
  });

  // Zustaendigen-Filter und Gruppierung arbeiten auf den SCHON geladenen Zeilen
  // (#1057) - kein Nachladen, der Monat liegt vollstaendig vor.
  budgetMod._container!.querySelector('#budget-clear-responsible-filter')?.addEventListener('click', () => {
    state.responsibleFilterId = null;
    renderBody();
  });
  // Die beiden Gruppierungen schliessen einander aus (#1889): wer eine
  // einschaltet, schaltet die andere ab.
  const toggleGrouping = (key: 'groupByResponsible' | 'groupByDay') => () => {
    const on = !state[key];
    state.groupByResponsible = key === 'groupByResponsible' && on;
    state.groupByDay = key === 'groupByDay' && on;
    try {
      localStorage.setItem(GROUP_RESPONSIBLE_KEY, state.groupByResponsible ? '1' : '0');
      localStorage.setItem(GROUP_DAY_KEY, state.groupByDay ? '1' : '0');
    } catch { /* Private-Mode */ }
    vibrate(10);
    renderBody();
    // Der Eintrag lag im Menue, das mit dem Neuaufbau verschwindet - der Fokus
    // geht an dessen Knopf zurueck statt auf <body>.
    budgetMod._container!.querySelector<HTMLElement>('.budget-list-tools')?.focus();
  };
  budgetMod._container!.querySelector('#budget-group-responsible')?.addEventListener('click', toggleGrouping('groupByResponsible'));
  // Accounts grouped by type (#3320): the same switch as on the Accounts tab,
  // saved under the same key; it only changes how the filter list is drawn.
  budgetMod._container!.querySelector('#budget-ledger-group-account-type')?.addEventListener('click', () => {
    state.groupAccountsByType = !state.groupAccountsByType;
    try { localStorage.setItem(GROUP_ACCOUNT_TYPE_KEY, state.groupAccountsByType ? '1' : '0'); } catch { /* Private-Mode: nur diese Sitzung */ }
    vibrate(10);
    renderBody();
    budgetMod._container!.querySelector<HTMLElement>('.budget-list-tools')?.focus();
  });
  budgetMod._container!.querySelector('#budget-group-day')?.addEventListener('click', toggleGrouping('groupByDay'));
  // Traeger ist `#budget-body`: `#budget-list` baut jeder renderBody() neu.
  stagger(budgetMod._container!.querySelector('#budget-list')?.querySelectorAll('.budget-entry') ?? [], { host: budgetMod._container!.querySelector('#budget-body') });

  budgetMod._container!.querySelector('#budget-list')?.addEventListener('click', async (e: any) => {
    // Der Riegel vor der ersten Aktion (siehe READ_SAFE_ACTIONS): das Markup
    // nimmt die Affordanz, das hier nimmt auch dem uebrig gebliebenen Knoten
    // die Wirkung. Der Zustaendigen-Filter traegt kein `data-action` und
    // bleibt - er liest nur.
    const action = e.target.closest('[data-action]');
    if (action && readOnly() && !READ_SAFE_ACTIONS.has(action.dataset.action)) return;

    const confirmBtn = e.target.closest('[data-action="confirm"]');
    if (confirmBtn) { await openConfirmBookingModal(parseInt(confirmBtn.dataset.id, 10)); return; }

    const plannedBtn = e.target.closest('[data-action="toggle-planned"]');
    if (plannedBtn) { togglePlanned(plannedBtn); return; }

    // Ein Klick auf die Avatare filtert auf diese Person (#1057) - dieselbe
    // Geste wie der Konto-Drilldown, und sie braucht kein eigenes Bedienelement
    // in einer Kopfzeile, die schon voll ist.
    const respBtn = e.target.closest('[data-responsible]');
    if (respBtn) {
      const id = parseInt(respBtn.dataset.responsible, 10);
      toggleResponsibleFilter(state, id);
      renderBody();
      return;
    }

    // Die erwartete Abo-Zahlung (#1844) hat keine Buchung, die sich oeffnen
    // liesse; ihre Zeile wechselt in den Abo-Reiter, wo das Abo steht und
    // verlaengert wird. Ohne `data-action`, wie der Zustaendigen-Filter: der
    // Wechsel liest nur und gilt auch bei `budget: read`.
    const subscriptionRow = e.target.closest('[data-open-subscription]');
    if (subscriptionRow && !action) {
      // setActive() malt die Leiste und ruft changeTab() mit der Richtung.
      // Der Fokus geht auf den Reiter: der getippte Knopf verschwindet mit
      // dem Wechsel, und ohne Umzug fiele er auf <body>.
      // Ein Filter aus einem frueheren Besuch der Abo-Liste bliebe sonst
      // stehen, und das Abo, zu dem die Zeile fuehrt, fehlte dort.
      clearSubscriptionFilters();
      budgetMod._tablist?.setActive('subscriptions', { focus: true });
      return;
    }

    // DER TIPP OEFFNET DAS LESEBLATT (R24, E1; Critique G4-Budget-P2-4).
    // Mit Schreibrecht steht Bearbeiten als der eine Primaerknopf darin; bei
    // `read` dieselbe Ansicht ohne Fuss (openEntryReadView).
    const item = e.target.closest('.budget-entry[data-id]');
    if (item && !action) {
      const entry = findEntry(parseInt(item.dataset.id, 10));
      if (entry) openEntryReadView(entry, { editable: !readOnly() && !entry.details_hidden });
    }
  });

  // Kein keydown-Handler mehr: Enter/Space auf dem Titel-Button feuert dessen
  // nativen click, der ueber die Delegation oben im Edit-Modal landet.
}

export function budgetChip(): Markup {
  let chip: Markup = nothing;
  if (state.categoryFilter != null) {
    if (state.subcategoryFilter != null) {
      chip = html`<button class="budget-account-chip" type="button"
                    data-clear-subcategory-category="${state.categoryFilter}"
                    data-clear-subcategory-key="${state.subcategoryFilter.key}"
                    aria-label="${t('budget.clearCategoryFilter', {
                      name: categoryFilterLabel(),
                    })}">
              <i data-lucide="tag" class="icon-sm" aria-hidden="true"></i>
              <span>${categoryFilterLabel()}</span>
              <i data-lucide="x" class="icon-sm" aria-hidden="true"></i>
            </button>`;
    } else {
      chip = html`<button class="budget-account-chip" type="button"
                    data-clear-category-filter="${state.categoryFilter}"
                    aria-label="${t('budget.clearCategoryFilter', {
                      name: categoryLabel(state.categoryFilter),
                    })}">
              <i data-lucide="tag" class="icon-sm" aria-hidden="true"></i>
              <span>${categoryLabel(state.categoryFilter)}</span>
              <i data-lucide="x" class="icon-sm" aria-hidden="true"></i>
            </button>`;
    }
  }
  return chip;
}

export function updateTabs() {
  budgetMod._container!.classList.toggle('budget-page--split-active', state.activeTab === 'split-expenses' || budgetMod._user?.access_scope === 'split_guest');
  budgetMod._container!.classList.toggle('budget-page--loans-active', state.activeTab === 'loans');
  budgetMod._container!.classList.toggle('budget-page--subscriptions-active', state.activeTab === 'subscriptions');
  // Tab-Optik (aktive Pille, aria-selected, Roving-Tabindex) trägt jetzt
  // wireTablist; hier bleiben nur Panel-Verknüpfung und Scroll-Fade.
  const panel = budgetMod._container!.querySelector('#budget-body');
  if (panel) panel.setAttribute('aria-labelledby', `budget-tab-${state.activeTab}`);
  // Scroll-Fade der Tab-Leiste hält wireScrollFade selbst aktuell (Audit F-06).

  syncPeriod();
  syncAddAction();
}

/** What the head says about the period; the ledger search calls it alone (views/ledger.ts). */
export function syncPeriod() {
  // Monatsnavigation als Block: entweder der ganze Monats-Umschalter gehört zum
  // Tab oder keines seiner Teile. Kein sichtbares Monatslabel ohne Pfeile mehr.
  const caps = tabCaps();
  ['#budget-prev', '#budget-next', '#budget-today', '#budget-label'].forEach((selector) => {
    const el = budgetMod._container!.querySelector<HTMLElement>(selector);
    if (el) el.hidden = !caps.month;
  });
  // Verfeinerung fuer „Aktuell" (#1164): auf dem aktuellen Zeitraum bleibt der
  // Reset verborgen, auch wenn der Tab Monatsnavigation traegt.
  syncCurrentButton();
  // Wo kein Stepper steht, steht der Grund: der Slot bleibt besetzt, statt eine
  // Lücke zu hinterlassen, die der Nutzer als „Monat gilt noch" lesen könnte.
  const note = budgetMod._container!.querySelector<HTMLElement>('#budget-period-note');
  if (note) {
    note.hidden = !caps.note;
    if (caps.note) note.textContent = t(caps.note);
  }
  const rangeSlot = budgetMod._container!.querySelector<HTMLElement>('#budget-range-slot');
  if (rangeSlot) rangeSlot.hidden = !caps.range;
  syncStatsRange();
}

/**
 * EIN Anlege-Knopf je Tab: der FAB (#fab-new-budget), mobil schwebend, am
 * Zeigergeraet vom Router in den Kopf gedockt. Er zeigt die Aktion des aktiven
 * Tabs - oder gar nichts (Berichte hat keine Neu-Aktion; die Aufteilung im
 * Archiv auch nicht). Eigene Funktion, weil die eingebettete Aufteilung sie
 * bei jedem Archiv-Wechsel erneut ruft (onAddableChange), ohne den ganzen
 * Tab-Abgleich.
 *
 * JEDER TAB NENNT SEIN NOMEN (Komponenten-Kanon, Runde 7 D3). Vorher trug der
 * handgeschriebene Kopfknopf nur auf zwei Tabs ein Wort ("Eintrag",
 * "Ausgabe") und auf Plan, Konten, Abos und Darlehen ein nacktes "+", weil
 * `newLabel` nur Nomen je MODUL kannte. Jetzt hat jeder Tab seins
 * (`TAB_CAPS.label`), und das sichtbare Wort steht weiter nur dort, wo es zur
 * Aktion passt: `setPageFabAction` zieht Nomen, `aria-label` und das Wort am
 * schon angedockten Knopf gemeinsam nach - nie ein Nomen des vorigen Tabs
 * (WCAG 2.5.3, Codex-Review zu PR #754).
 */
function syncAddAction() {
  const caps = tabCaps();
  const splitBlocked = caps === TAB_CAPS['split-expenses'] && !canAddSplitExpense();
  const add = splitBlocked ? null : caps.add;
  const addLabel = add ? t(add) : '';
  const fab = findPageFab('fab-new-budget');
  if (!fab) return;
  // Kein `onClick`: der Handler haengt einmal per addEventListener (render()),
  // setPageFabAction setzt nur `onclick` und laesst ihn stehen.
  // Ein versteckter Knopf behaelt ein Nomen: ohne `data-dock-label` dockt der
  // Router ihn nicht an (dockFabIntoToolbar), und wer per `?tab=reports`
  // einsteigt, saehe ihn nach dem Wechsel auf einen Anlege-Tab schwebend
  // statt im Kopf - dasselbe Muster wie der Kontext-FAB der Gesundheit.
  setPageFabAction(fab, {
    hidden: !add,
    label: addLabel,
    dockLabel: add ? t(caps.label!) : (fab.dataset.dockLabel || t('newLabel.budget')),
  });
  // Den Titel mit dem Kuerzel zieht setPageFabAction mit dem aria-label nach.
}
