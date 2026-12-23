/**
 * The page frame: tabs, the page FAB, the current tab.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { createPageFab, setPageFabAction } from '/utils/fab.ts';
import { wireTablist } from '/utils/tablist.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { wireScrollFade } from '/utils/scroll-fade.ts';
import { swapContent } from '/utils/content-swap.ts';
import { state, housekeepingState } from './state.ts';
import type { HousekeepingTab } from './types.ts';
import { readOnly, mayManageWorkers, readOnlyLatch } from './access.ts';
import { renderTasks } from './views/tasks.ts';
import { renderDashboard } from './views/dashboard.ts';
import { watchReportPeriodPlace, renderReports, syncReportPeriod } from './views/reports.ts';
import { renderStaff } from './views/staff.ts';
import { openTaskCreateModal } from './dialogs/task-create.ts';
import { openStaffModal } from './dialogs/staff.ts';

// TEXT-REITER OHNE ICON (D3, Critique 2026-10-16): vier Bereiche sind Text-
// Reiter wie ueberall; mit Zeichen davor lief "Haushaltshilfen" bei 390px
// aus der Leiste.
function renderTabButton(tab: HousekeepingTab, label: string): Markup {
  const on = state.tab === tab;
  return html`
    <button class="housekeeping-tab sub-tab${on ? ' sub-tab--active' : ''}" type="button" role="tab"
            data-tab-id="${tab}" aria-controls="housekeeping-content"
            aria-selected="${on ? 'true' : 'false'}" aria-current=${on ? 'page' : nothing} tabindex="${on ? '0' : '-1'}">
      <span class="sub-tab__label">${label}</span>
    </button>
  `;
}

function updateHousekeepingFab() {
  if (!housekeepingState.fab) return;
  // Bei `read` blendet layout.css den FAB schon aus; hier faellt auch seine
  // Aktion weg - ausgeblendet ist nicht unerreichbar.
  const content = () => document.querySelector<HTMLElement>('#housekeeping-content');
  if (state.tab === 'tasks' && !readOnly()) {
    setPageFabAction(housekeepingState.fab, {
      label: t('housekeeping.addTask'),
      dockLabel: t('newLabel.tasks'),
      onClick: () => openTaskCreateModal(content()),
    });
  } else if (state.tab === 'staff' && mayManageWorkers()) {
    setPageFabAction(housekeepingState.fab, {
      label: t('housekeeping.addWorker'),
      dockLabel: t('newLabel.housekeepingWorker'),
      onClick: () => openStaffModal(null, content()),
    });
  } else {
    // BEWUSST OHNE FAB auf „Uebersicht" und „Berichte" (Critique 2026-10-16,
    // D5 geprueft): dort gibt es nichts anzulegen. Ein Besuch entsteht nur
    // ueber Ein- und Auschecken - ein Zustandswechsel an der Karte der
    // Haushaltshilfe, kein Anlegen -, und die Berichte lesen. Ein FAB, der dort
    // „Aufgabe" anlegte, waere ein Weg in einen anderen Reiter; einer, der
    // eincheckte, ein zweiter Weg neben dem Knopf an der Karte.
    setPageFabAction(housekeepingState.fab, { hidden: true, dockLabel: housekeepingState.fab.dataset?.dockLabel || t('newLabel.tasks') });
  }
}

export function renderShell(container: HTMLElement) {
  // Kopf nach der Kopfregel (DESIGN.md): Zeile 1 Titel, Zeile 2 die Reiter -
  // auf jedem Reiter derselbe Kopf.
  //
  // DER ZEITRAUM DES BERICHTE-REITERS STEHT UNTER DEN REITERN (Critique R17),
  // als eigene Zeile zwischen Kopf und Inhalt (#housekeeping-period). Bis
  // dahin stand er im Center-Slot des Kopfs: mobil schob er sich als Zeile
  // ZWISCHEN Titel und Reiter, und die Leiste sprang beim Wechsel auf
  // "Berichte" von y=53 auf y=105 unter dem Finger weg (Kopf 118 -> 170px).
  // Im Kopf UNTER die Leiste ruecken geht nicht: die Shell dockt den Kopf an
  // seiner letzten Zeile an (der Andock-Helfer in utils/collapsing-header.ts), dann wanderten
  // die Reiter aus dem Bild und der Stepper bliebe stehen. Dieselbe Stelle wie
  // im Schichtplan/Vergleich: der Zeitraum gehoert dem Reiter, also steht er
  // an dessen Anfang. Der Slot liegt AUSSERHALB von #housekeeping-content,
  // weil der Inhalt bei jedem Monatsschritt neu gebaut wird und der Pfeil,
  // auf dem jemand blaettert, seinen Fokus behalten muss; auf den anderen
  // Reitern ist er leer und verborgen (syncReportPeriod()).
  //
  // AM DESKTOP STEHT ER WIEDER IN DER TITELZEILE (Entscheidung R17, E16). Dort
  // sprang nie etwas - Titel, Zeitraum und Kopf-Pille teilen sich Zeile 1 -,
  // und unter den Reitern scrollte der Monat mit dem Inhalt weg. Ein Knoten,
  // zwei Plaetze: placeReportPeriod() haengt den Slot ab 1024px (ab dort dockt
  // auch die Kopf-Pille an) als Center-Slot in den Kopf und darunter zurueck
  // zwischen Kopf und Inhalt. Das Markup traegt den schmalen Platz, damit eine
  // Seite ohne `matchMedia` die Reiter nie verschiebt.
  // Breitenregel (DESIGN.md, R16 2026-10-05): Flaeche mit Spalten. Die Seite
  // fuehrt das breite Mass, der Kopf endet in allen vier Reitern an derselben
  // Kante (vorher 996 in der Uebersicht, 720 in den anderen - der Knopf
  // sprang mit). Die Listenreiter stehen im Spaltenraster (`.page-columns`):
  // Liste auf dem Lesemass, daneben Kennzahlen bzw. das Protokoll.
  draw(container, html`
    <section class="housekeeping-page app-page app-page--dashboard app-page--columns" data-composition="dashboard" aria-labelledby="housekeeping-title">
      <header class="page-toolbar page-toolbar--narrow page-toolbar--tabs-title housekeeping-toolbar">
        <h1 class="page-toolbar__title" id="housekeeping-title">${t('housekeeping.title')}</h1>
        <div class="page-toolbar__actions"></div>
        <nav class="housekeeping-tabs page-toolbar__bar" role="tablist" aria-label="${t('housekeeping.bottomNav')}">
          ${/* R20: die Reiter heissen nach ihrem Inhalt, nicht wie die Kapsel-
                Tabs "Uebersicht" und "Aufgaben" darunter (Re-Critique a5). */ nothing}
          ${renderTabButton('dashboard', t('housekeeping.tabVisits'))}
          ${renderTabButton('tasks', t('housekeeping.tabChores'))}
          ${renderTabButton('reports', t('housekeeping.reports'))}
          ${renderTabButton('staff', t('housekeeping.staffTitle'))}
        </nav>
      </header>
      <div class="housekeeping-period" id="housekeeping-period" hidden></div>
      <div class="housekeeping-content" id="housekeeping-content"></div>
    </section>
  `);

  housekeepingState.fab = createPageFab({ id: 'housekeeping-fab', dockLabel: t('newLabel.tasks') });
  const page = container.querySelector<HTMLElement>('.housekeeping-page')!;
  page.appendChild(housekeepingState.fab);
  // Der Riegel fuer jeden Knopf der Seite (siehe readOnlyLatch()). Er haengt an
  // der Seite, die hier jedes Mal neu entsteht, und damit auch am Kopf mit dem
  // Monats-Stepper des Berichte-Tabs.
  page.addEventListener('click', readOnlyLatch, true);
  page.addEventListener('submit', readOnlyLatch, true);
  watchReportPeriodPlace(page);

  wireTablist(container.querySelector('.housekeeping-tabs'), {
    activeId: state.tab,
    onChange: (id: string, { direction = 0 }: { direction?: number } = {}) => { state.tab = id as HousekeepingTab; renderCurrentTab(container, { direction }); },
  });
  // Geteilte gleitende Kapsel (Re-Critique 2026-09-27, D8); `key`, weil die
  // Seite den Kopf bei jedem Aufruf neu baut.
  attachSegmentIndicator(container.querySelector<HTMLElement>('.housekeeping-tabs')!, { key: 'housekeeping-tabs' });
  // Scroll-Affordanz der Bar-Zeile: laeuft die Leiste ueber (schmale Geraete,
  // lange Locales), zeigt der geteilte Peek-Fade (.page-toolbar__bar) den
  // Anschnitt statt Tabs stumm zu verstecken.
  wireScrollFade(container.querySelector('.housekeeping-tabs'));
  renderCurrentTab(container);
}

/* `direction` kommt nur vom Reiterwechsel (wireTablist): dann blendet der neue
 * Reiter in Schrittrichtung ein (utils/content-swap.ts). Jeder andere Aufruf -
 * erster Aufbau, Auffrischen nach einer Handlung - tauscht ohne Blende; dort
 * traegt die betroffene Zeile die Bewegung (redrawList/collapseRow). */
export function renderCurrentTab(container: HTMLElement, { direction = null }: { direction?: number | string | null } = {}) {
  const content = container.querySelector<HTMLElement>('#housekeeping-content');
  if (!content) return;
  // Der Reiter steht an der Seite (Stil-Haken je Reiter). Das Mass folgt ihm
  // NICHT mehr: die Seite hat eine Kante fuer alle Reiter (housekeeping.css).
  const page = container.querySelector<HTMLElement>('.housekeeping-page');
  if (page) page.dataset.tab = state.tab;
  swapContent(content, () => {
    content.replaceChildren();
    if (state.tab === 'tasks') renderTasks(content);
    else if (state.tab === 'reports') renderReports(content);
    else if (state.tab === 'staff') renderStaff(content);
    else renderDashboard(content);
  }, { direction: (direction ?? 0) as number, animate: direction !== null });
  // Der Zeitraum gehoert nur dem Berichte-Tab; renderReports() setzt ihn selbst.
  if (state.tab !== 'reports') syncReportPeriod(content);
  updateHousekeepingFab();
  if (window.lucide) window.lucide.createIcons({ el: container });
}
