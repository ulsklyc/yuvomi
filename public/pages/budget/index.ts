/**
 * Modul: Budget-Tracker (Budget)
 * Zweck: Monatsübersicht, Kategorie-Balkendiagramm (Canvas), Transaktionsliste,
 *        CRUD, CSV-Export
 * Abhängigkeiten: /api.js, /utils/toast-show.ts
 */

import { api } from '/api.js';
import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { foreign } from '/utils/lit-draw.ts';
import { renderSkeletonList } from '/utils/skeleton.ts';
import { setFallbackCurrency } from '/utils/money.ts';
import { normalizeBudgetMonthStart } from '/shared/budget-period.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { EXPENSES_ONLY_KEY, GROUP_RESPONSIBLE_KEY, GROUP_DAY_KEY, GROUP_ACCOUNT_TYPE_KEY } from './constants.ts';
import { state, budgetMod, budgetHooks } from './state.ts';
import { tabFromQuery, writeTabToUrl } from './tabs.ts';
import { readOnlyLatch } from './read-only.ts';
import { currentMonth, setHtml } from './format.ts';
import { watchHeadFit } from './shell/fit.ts';
import { loadBudgetMeta, loadMonth, loadAccounts, reportMetaError } from './data.ts';
import { openEntryReadView } from './dialogs/entry-read.ts';
import { onBudgetBodyClick } from './views/filters.ts';
import { resetSessionFilters, monthNav, syncCurrentButton, wireNav } from './shell/nav.ts';
import { renderBody, syncPeriod } from './views/body.ts';

export async function render(container: HTMLElement, { user }: { user?: { access_scope?: string; [key: string]: any } | null }) {
  budgetMod._container = container;
  budgetMod._user = user;
  state.month = currentMonth();
  // `state` ist ein Modul-Singleton und überlebt den Seitenwechsel. Filter sind
  // aber an eine Sitzung mit dem Modul gebunden: sonst zeigt das Budget nach
  // einer Woche noch den Kontoauszug von damals — beim Darlehens-Statusfilter
  // sogar ohne sichtbaren Hinweis. Der aktive Tab bleibt bewusst erhalten.
  resetSessionFilters(state);
  // Sprungziel von aussen (Dashboard-Kachel „Ausgleich offen"): ?tab= waehlt
  // den Reiter. Ohne Parameter bleibt der zuletzt aktive, wie bisher.
  const tabFromUrl = tabFromQuery(window.location.search);
  if (tabFromUrl) state.activeTab = tabFromUrl;
  if (user?.access_scope === 'split_guest') state.activeTab = 'split-expenses';
  // Ohne Parameter zeigt die Seite den zuletzt aktiven Reiter - die Adresse
  // nennt ihn ab jetzt auch, sonst fuehrte ein Neuladen woanders hin. Hier,
  // vor dem ersten await: der Router hat die Adresse gerade gesetzt, und
  // spaeter koennte sie schon einer anderen Seite gehoeren.
  writeTabToUrl(state.activeTab);

  if (user?.access_scope !== 'split_guest') {
    try {
      const [prefsRes, usersRes] = await Promise.all([
        api.get('/preferences'),
        // Fuer den Zustaendigen-Picker (#1057): nur Haushaltsmitglieder (#1207).
        // Faellt der Aufruf aus, bleibt die Liste leer und das Feld verschwindet -
        // eine Buchung ohne Picker ist besser als ein Formular, das gar nicht
        // aufgeht. Ein Gast bekommt hier ein 403 und landet genau dort.
        api.get('/family/members').catch(() => ({ data: [] })),
        loadBudgetMeta(),
      ]);
      state.currency = prefsRes.data?.currency ?? 'EUR';
      setFallbackCurrency(state.currency);
      state.budgetMode = prefsRes.data?.budget_mode === 'personal' ? 'personal' : 'shared';
      state.budgetMonthStart = normalizeBudgetMonthStart(prefsRes.data?.budget_month_start);
      // Which month is the running one is only known now (#2063).
      state.month = currentMonth();
      state.members = Array.isArray(usersRes.data) ? usersRes.data : (usersRes.data?.users ?? []);
    } catch { /* Fallback auf EUR */ }
  }
  state.expensesOnly = localStorage.getItem(EXPENSES_ONLY_KEY) === '1';
  state.groupByResponsible = localStorage.getItem(GROUP_RESPONSIBLE_KEY) === '1';
  state.groupByDay = !state.groupByResponsible && localStorage.getItem(GROUP_DAY_KEY) === '1';
  state.groupAccountsByType = localStorage.getItem(GROUP_ACCOUNT_TYPE_KEY) === '1';

  setHtml(container, html`
    <div class="budget-page app-page app-page--reading page-measure--narrow" data-composition="reading">
      <div class="page-toolbar page-toolbar--wrap page-toolbar--narrow page-toolbar--period page-toolbar--period-inline budget-nav">
        <h1 class="page-toolbar__title">${t('budget.title')}</h1>
        <!-- Der Kopf-Slot bleibt auf jedem Tab besetzt: entweder Stepper oder
             ein ruhiger Kontexttext. Eine Lücke machte jeden Tabwechsel zur
             Neuorientierung (Critique 2026-07-30, P1). -->
        <div class="page-toolbar__center budget-nav__month">${monthNav()}</div>
        ${state.budgetMode === 'personal' ? html`
        <div class="budget-scope" role="tablist" aria-label="${t('budget.scopeLabel')}">
          ${[['mine', t('budget.scopeMine')], ['household', t('budget.scopeHousehold')]].map(([id, label]) => {
            const on = id === state.scope;
            return html`<button class="sub-tab${on ? ' sub-tab--active' : ''}" type="button" role="tab" data-tab-id="${id}" aria-selected="${on ? 'true' : 'false'}" tabindex="${on ? '0' : '-1'}"><span class="sub-tab__label">${label}</span></button>`;
          })}
        </div>` : nothing}
        <!-- Slot fuer die Primaeraktion: am Zeigergeraet dockt der Router den
             FAB (#fab-new-budget) hier an, mit dem Nomen des aktiven Tabs
             (TAB_CAPS.label, syncAddAction). Kein eigener Kopfknopf mehr
             (Komponenten-Kanon, Runde 7 D3). -->
        <div class="page-toolbar__actions"></div>
        <!-- Bar-Zeile des Kopfs (Werkzeugzeilen-Regel): die 7 Tabs teilten sich
             den Actions-Slot mit dem Primaerknopf und hatten bei 1280px 138px
             fuer 606px Inhalt - 1 von 7 Tabs sichtbar. -->
        <div class="budget-tabs page-toolbar__bar" role="tablist" aria-label="${t('budget.tabsLabel')}">
          ${[
            ...(user?.access_scope === 'split_guest' ? [] : [
              ['budget',        t('budget.budgetTab')],
              ['accounts',      t('budget.accountsTab')],
              ['plan',          t('budget.planTab')],
              ['subscriptions', t('subscriptions.tabLabel')],
              ['loans',         t('budget.loansTab')],
              ['reports',       t('budget.reportsTab')],
            ]),
            ['split-expenses',  t('splitExpenses.tabLabel')],
          ].map(([id, label]) => {
            const on = id === state.activeTab;
            return html`<button class="sub-tab${on ? ' sub-tab--active' : ''}" id="budget-tab-${id}" type="button" role="tab" data-tab-id="${id}" aria-controls="budget-body" aria-selected="${on ? 'true' : 'false'}" tabindex="${on ? '0' : '-1'}"><span class="sub-tab__label">${label}</span></button>`;
          })}
        </div>
      </div>
      <div id="budget-body" role="tabpanel" tabindex="0" style="flex:1;display:flex;flex-direction:column;overflow:hidden;">
        ${foreign(renderSkeletonList({ rows: 6, lines: 2 }))}
      </div>
      <button class="page-fab" id="fab-new-budget" aria-label="${t('budget.newEntryFabLabel')}" data-dock-label="${t('newLabel.budget')}">
        <i data-lucide="plus" class="icon-xl" aria-hidden="true"></i>
      </button>
    </div>
  `);

  watchHeadFit(container.querySelector('.budget-nav'));
  // `#budget-body` bleibt ueber jeden renderBody() hinweg dasselbe Element -
  // nur seine Kinder werden ersetzt -, also genuegt EIN Riegel pro Seitenaufbau.
  container.querySelector('#budget-body')?.addEventListener('click', readOnlyLatch, true);

  const budgetBody = budgetMod._container!.querySelector('#budget-body');

  budgetBody?.addEventListener('click', (event) => onBudgetBodyClick(event, budgetBody));

  // Werkzeug-Menue der Buchungsliste (listToolsMenu): Position, Schliessen
  // und Pfeiltasten haengen an der stabilen Wurzel, nicht am ersetzten Panel.
  installPopoverMenus(container);

  // Vor dem ersten Laden synchronisieren, nicht erst danach: `state.month` und
  // `state.activeTab` stehen schon, also kann „Aktuell" seinen Zielzustand VOR
  // dem ersten Bildaufbau bekommen. Sonst rendert monthNav() ihn sichtbar,
  // der Ladevorgang laeuft, und erst renderBody() (nach dem Await) versteckt
  // ihn wieder - ein sichtbares Aufblitzen bei jedem frischen Laden von
  // /budget (PR #1200 Review, Befund 5).
  syncCurrentButton();

  if (user?.access_scope !== 'split_guest') {
    // Konten beim Mount laden (Salden sind monatsunabhängig). Ein Monatswechsel lädt sie nur
    // mit Fremdwährung nach (loadMonth). Namensliste versorgt die Transaktions-Meta.
    await Promise.all([loadMonth(state.month), loadAccounts()]);
  } else {
    state.summary = { income: 0, expenses: 0, balance: 0, byCategory: [] };
    state.prevSummary = null;
    state.entries = [];
  }
  renderBody();
  wireNav();
  reportMetaError();
}

// The calls from a lower part up into a higher one (state.ts, budgetHooks).
budgetHooks.renderBody = renderBody;
budgetHooks.openEntryReadView = openEntryReadView;
budgetHooks.syncPeriod = syncPeriod;

export { entryFormErrors } from './dialogs/entry-form.ts';
export { __test } from './test-hooks.ts';
