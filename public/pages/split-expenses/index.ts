/**
 * Entry of the split expenses page: render() and the names the budget page uses.
 * The parts are ordered from the bottom up (a part imports only parts before it):
 * state, shared helpers, loading, dialogs, actions, views, the shell, this entry.
 * A lower part redraws the page through `splitHooks.renderAll`.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { renderSkeletonList } from '/utils/skeleton.ts';
import { metricGlanceSkeletonHtml, metricCardsSkeletonHtml } from '/utils/metric-glance.ts';
import { state, splitState, splitHooks } from './state.ts';
import { loadedGroupId, readOnly } from './common.ts';
import { loadGroupData, loadInitial } from './data.ts';
import { lastGroupId } from './last-group.ts';
import { openExpenseModal } from './dialogs/expense.ts';
import { groupsPanelHead } from './views/groups.ts';
import { bindShell, renderAll } from './shell.ts';
import type { SplitPrefill, SplitRenderOptions } from './types.ts';

// The hooks of state.ts (splitHooks): lower parts reload and draw through them.
splitHooks.renderAll = renderAll;

export { __test } from './test-hooks.ts';
export { canAddSplitExpense, openNewSplitExpense } from './shell.ts';
export { debtSentence } from './common.ts';
export { entrySplitFields, wireEntrySplit } from './dialogs/entry-split.ts';
export { rememberGroup } from './last-group.ts';

export function prefillSplitExpense(data: SplitPrefill | null | undefined) {
  splitState._pendingPrefill = data ?? null;
}

// The budget draws this tab twice on a tab switch: only the latest render goes on.
let latestRender = 0;

export async function render(container: HTMLElement, { user, embedded = false, onAddableChange = null, onBudgetEntriesChange = null }: SplitRenderOptions = {}) {
  const own = ++latestRender;
  splitState._container = container;
  splitState._embedded = embedded;
  splitState._onAddableChange = onAddableChange;
  splitState._onBudgetEntriesChange = onBudgetEntriesChange;
  state.user = user || null;
  // Eine Uebergabe aus dem Budget waehlt unter allen aktiven Gruppen (#2592).
  if (splitState._pendingPrefill) Object.assign(state, { groupStatus: 'active', query: '' });
  // `split`, nicht `reading`: Kopf und Kennzahlenband stehen ueber einem
  // zweispaltigen .split-layout (Gruppen links, Detail rechts) - das IST die
  // Bauart des Modus. Das Raster selbst traegt die Seite noch in eigenem CSS
  // (Container-Queries statt Viewport-Breite, siehe split-expenses.css);
  // das Shell-Raster wirkt nur auf .app-page__body, den es hier nicht gibt.
  //
  // EINGEBETTET (budget.js ruft immer mit embedded:true - es gibt heute keine
  // eigenstaendige Route) TRAEGT DAS PANEL KEINEN EIGENEN KOPF MEHR
  // (Critique 2026-09-25): hier standen ein zweiter Seitentitel („Gemeinsame
  // Ausgaben"), eine Beschreibung und ein Sekundaerknopf, obwohl der Tab
  // „Aufteilung" heisst und der Budget-Kopf die Seite schon benennt. Der Tab-
  // Name bleibt der EINE Begriff; die Ueberschrift steht fuer die Gliederung
  // als sr-only-<h2> (Budget > Aufteilung > Gruppe > Abschnitt), wie Konten und
  // Darlehen. „Ausgabe hinzufuegen" ist der FAB des Budgets (#fab-new-budget,
  // TAB_CAPS) - mobil schwebend, am Desktop in den Budget-Kopf gedockt, statt
  // dass ein eigener #split-fab ueber „87,50 €" schwebt. Unveraendert bleibt die (heute nicht erreichte)
  // eigenstaendige Zukunft: <h1>, Beschreibung, Primaerknopf und eigener FAB.
  const head = embedded
    ? html`<h2 class="sr-only">${t('splitExpenses.tabLabel')}</h2>`
    : html`<header class="panel-head split-topbar">
        <div>
          <h1 class="split-title">${t('splitExpenses.title')}</h1>
          <p class="split-subtitle">${t('splitExpenses.subtitle')}</p>
        </div>
        ${readOnly() ? nothing : html`<button class="btn btn--primary" id="split-add-expense">
          <i data-lucide="plus" class="icon-md" aria-hidden="true"></i>
          ${t('splitExpenses.addExpense')}
        </button>`}
      </header>`;
  const fab = embedded ? nothing : html`
      <button class="page-fab" id="split-fab" aria-label="${t('splitExpenses.addExpense')}" data-dock-label="${t('newLabel.splitExpenses')}">
        <i data-lucide="plus" class="icon-xl" aria-hidden="true"></i>
      </button>`;
  draw(container, html`
    <div class="split-page app-page app-page--split" data-composition="split">
      ${head}
      <div class="split-layout">
        <aside class="split-groups-panel">
          <!-- SCHMAL IST DIE GRUPPENWAHL EINE ZEILE (R16, Critique 2026-10-05):
               Kopf der Liste, Segment und alle Gruppen standen mobil als 284px
               Verwaltung vor der ersten Ausgabe (y=975). Der Knopf nennt die
               aktive Gruppe und klappt die Liste auf; breit ist er
               ausgeblendet und die Liste steht immer (split-expenses.css). -->
          <button type="button" class="split-group-switch" id="split-group-switch"
                  aria-expanded="false" aria-controls="split-groups-body"></button>
          <div class="split-groups-body" id="split-groups-body">
          <!-- Das geteilte Suchfeld (gefuellte Kapsel) statt eines eigenen mit
               sichtbarem Label darueber, das nur den Platzhalter wiederholte
               (Komponenten-Kanon, Critique 2026-09-26 P1). Es steht IM Kopf
               der Liste, die es filtert (.section-toolbar wie das Hauptbuch,
               R14 P1): mobil in seiner Icon-Form statt einer eigenen 48px-Zeile
               vor der ersten Gruppe. -->
          ${groupsPanelHead(embedded)}
          <!-- Geteilter Umschalter-Baustein des Budget-Moduls statt eigener
               Pillen-Optik, und role="radiogroup" statt role="group": eine
               Einfachauswahl, die ihren Zustand ansagt und über die geteilte
               Verhaltensschicht Pfeiltasten mitbringt (Critique 2026-07-30, P1). -->
          <div class="segmented split-status-filter" id="split-status-filter" role="radiogroup" aria-label="${t('splitExpenses.statusLabel')}">
            ${[['active', 'splitExpenses.statusActive'], ['archived', 'splitExpenses.statusArchived']].map(([id, key]) => {
              const on = state.groupStatus === id;
              return html`<button type="button" class="segmented__item${on ? ' is-active' : ''}"
                  role="radio" data-tab-id="${id}" aria-checked="${on}"
                  tabindex="${on ? '0' : '-1'}">${t(key)}</button>`;
            })}
          </div>
          <!-- Die Summe ueber alle Gruppen (R17, E5) steht bei der Liste, die sie
               zusammenzaehlt - die Kurzzeile oben gehoert der gewaehlten Gruppe. -->
          <p class="split-groups-total" id="split-groups-total" hidden></p>
          <div class="split-groups" id="split-groups"></div>
          </div>
        </aside>
        ${/* KEIN ZWEITES <main> (R20, axe landmark-*): der Ausgleich steht als
             Reiter im Budget, und dessen Seite liegt schon in #main-content der
             Shell - ein <main> darin war ein zweiter Hauptbereich. */ nothing}
        ${/* GRUPPENWAHL ZUERST, DIE KENNZAHL BEI IHRER GRUPPE (R21 S7, D9). Die
              Kennzahlen der gewaehlten Gruppe standen ueber der ganzen Seite:
              mobil "Du schuldest 24,14 €" vor der Gruppenwahl, die erst sagt,
              wessen Schuld das ist, und breit eine eigene Kartenreihe ueber
              Gruppenliste und Gruppe (41px Luft unter den Reitern statt 25).
              Jetzt stehen sie in der Spalte der Gruppe, direkt ueber ihrem
              Kopf - die Gruppenliste beginnt oben, wie jede Liste daneben. */ nothing}
        <div class="split-main-column">
          <!-- Mobil EINE Zeile statt drei Karten (R14 P1): die Glance-Zeile
               klappt die Kennzahl-Zeile auf (metric-glance.js, budget.css). -->
          <div id="split-glance">${/* Der Kennzahl-Slot steht ab dem ersten Bild in seiner Form (R22, D4). */ foreign(metricGlanceSkeletonHtml())}</div>
          <section class="metric-grid budget-glance-details" id="split-summary">${foreign(metricCardsSkeletonHtml(1, { note: false, tag: 'div' }))}</section>
          <div class="split-main" id="split-main" aria-busy="true">${foreign(renderSkeletonList({ rows: 5, lines: 2 }))}</div>
        </div>
      </div>${fab}
    </div>
  `);
  if (window.lucide) lucide.createIcons({ el: splitState._container });
  // Eingebettet verdrahtet budget.js die Menues an seiner Seitenwurzel.
  if (!embedded) installPopoverMenus(splitState._container!);
  await loadInitial(splitState._pendingPrefill ? lastGroupId(state.user?.id) : null);
  // The later render loads the members; this one would open the handover without them (#2592).
  if (own !== latestRender) return;
  bindShell();
  renderAll();

  // Erst NACH renderAll(): der Dialog braucht die geladenen Gruppen und
  // Mitglieder, sonst stuende er ohne Beteiligte da.
  if (splitState._pendingPrefill) {
    // Another load of the group overtook this one: the dialog would not open without its members (#3740).
    if (state.activeGroupId && !loadedGroupId()) {
      await loadGroupData();
      if (own !== latestRender) return;
      renderAll();
    }
    const prefill = splitState._pendingPrefill;
    splitState._pendingPrefill = null;
    openExpenseModal(null, prefill);
  }
}
