/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { renderPageSearch } from '/utils/page-search.ts';
import { pageToolsMenuHtml } from '/utils/popover-menu.ts';
import { filterButtonHtml } from '/utils/filter-sheet.ts';
import { splitViewDetailHtml } from '/utils/master-detail.ts';
import { foreign } from '/utils/lit-draw.ts';
import { state } from '../state.ts';
import { readOnly } from '../access.ts';
import { activeFilterCount, toolsMenuItems } from './filters.ts';

/** Das Skelett der Seite vor dem ersten Laden (render): Kopf, Liste mit Platzhaltern, Detailspalte, FAB. */
export function pageSkeleton({ isKanban, isHistory }: { isKanban: boolean; isHistory: boolean }) {
  const isRoutines = state.viewMode === 'routines';
  return html`
    <div class="tasks-page app-page app-page--full${state.viewMode !== 'kanban' ? ' app-page--list-detail' : ''}" data-composition="full">
      <div class="page-toolbar page-toolbar--wrap page-toolbar--title-tools tasks-toolbar">
        <h1 class="page-toolbar__title">${t('tasks.title')}</h1>
        ${foreign(renderPageSearch({
          id: 'tasks-search',
          label: t('tasks.searchPlaceholder'),
          placeholder: t('tasks.searchPlaceholder'),
          value: state.searchQuery,
          clearLabel: t('common.searchClear'),
          className: 'tasks-toolbar__search page-toolbar__center',
        }))}
        <div class="page-toolbar__actions">
          <!-- KOPFREGEL MOBIL (2026-09-26): unter dem Large Title EINE Zeile -
               Such-Icon, Ansicht, „Filter (n)" und EIN Werkzeugmenue, wie in
               den Dokumenten. Vorher standen hier sechs lose Knoepfe (Liste,
               Kanban, Verlauf, Mehrfachauswahl, Kategorien, Tags), die Suche
               fiel dadurch allein in eine dritte Zeile, und darunter kam noch
               eine Chipzeile: Kopf 176px, erste Aufgabe bei y=287 (A3 P1-2).
               Die Chipzeile ist ins Filterblatt gewandert - "Offen", "Mir
               zugewiesen", "Geplante" und die Gruppierung stehen dort
               beschriftet, die ZAHL am Knopf sagt, dass etwas gesetzt ist
               (Kalender-Muster). Der Verlauf ist seit R19 die dritte Wahl im
               Segment: als Menue-Schalter hatte er keinen aktiven Ort. -->
          ${/* DIE ANSICHTSWAHL IST DAS KANON-SEGMENT (D1, Critique 2026-10-16):
                `.segmented` in der Icon-Variante mit gleitender Kapsel statt des
                eigenen `.group-toggle`. Unter 768px steht sie als Einfachauswahl
                im Werkzeugmenue (wie in den Dokumenten): Lupe, Filter und Menue
                passen dann neben den Large Title, und die zweite Kopfzeile
                entfaellt (Kopfregel mobil 1a). Unter 390px passen nur noch
                zwei Knoepfe, der Filter steht dort ebenfalls im Menue (#2425). */ nothing}
          <div class="segmented segmented--icons tasks-view-toggle" id="view-toggle" role="group" aria-label="${t('tasks.viewToggleLabel')}">
            <button type="button" class="segmented__item${isKanban || isHistory || isRoutines ? '' : ' is-active'}" data-view="list"
                    title="${t('tasks.listView')}" aria-label="${t('tasks.listView')}" aria-pressed="${!isKanban && !isHistory && !isRoutines}">
              <i data-lucide="list" class="icon-md" aria-hidden="true"></i>
              <span class="tasks-view-toggle__label">${t('tasks.listView')}</span>
            </button>
            <button type="button" class="segmented__item${isKanban ? ' is-active' : ''}" data-view="kanban"
                    title="${t('tasks.kanbanView')}" aria-label="${t('tasks.kanbanView')}" aria-pressed="${isKanban}">
              <i data-lucide="columns" class="icon-md" aria-hidden="true"></i>
              <span class="tasks-view-toggle__label">${t('tasks.kanbanView')}</span>
            </button>
            <button type="button" class="segmented__item${isHistory ? ' is-active' : ''}" data-view="history"
                    title="${t('tasks.historyView')}" aria-label="${t('tasks.historyView')}" aria-pressed="${isHistory}">
              <i data-lucide="history" class="icon-md" aria-hidden="true"></i>
              <span class="tasks-view-toggle__label">${t('tasks.historyView')}</span>
            </button>
            <button type="button" class="segmented__item${isRoutines ? ' is-active' : ''}" data-view="routines"
                    title="${t('tasks.routinesView')}" aria-label="${t('tasks.routinesView')}" aria-pressed="${isRoutines}">
              <i data-lucide="rotate-cw" class="icon-md" aria-hidden="true"></i>
              <span class="tasks-view-toggle__label">${t('tasks.routinesView')}</span>
            </button>
          </div>
          ${/* D2: der Ausloeser ist ein Kopf-Icon-Knopf, die Zahl aktiver Filter
                steht als Badge daran - kein Wort "Filter" mehr, das mobil die
                Titelzeile sprengte. */ nothing}
          ${foreign(filterButtonHtml({ id: 'tasks-filter-btn', count: activeFilterCount(), className: 'tasks-toolbar__filter' }))}
          ${/* Alles, was die Seite VERWALTET statt zeigt, steht beschriftet
                im Menue (documents-tools-btn). Die schreibenden Eintraege
                fehlen bei Nur-lesen (#467), der Verlauf bleibt: er zeigt nur. */ nothing}
          ${foreign(pageToolsMenuHtml({ id: 'tasks-tools-menu', label: t('common.moreActions'), items: toolsMenuItems() }))}
          ${/* DIE PRIMAERAKTION IST DER FAB (#fab-new-task, unten): die Shell
                dockt ihn am Zeigergeraet mit seinem Nomen hier an
                (dockFabIntoToolbar), wie in jedem Modul. Ein eigener Kopfknopf
                war die zweite Bauart derselben Handlung (Re-Critique
                2026-09-27, D3). */ nothing}
        </div>
      </div>

      <div class="tasks-body">
        <div class="page-chip-row tasks-due-row" id="tasks-due-row" hidden></div>
        ${/* DIE SAMMELAKTIONEN STEHEN IN DER PILLE DER SHELL
              (utils/bulk-pill.ts, updateBulkActionsBar), wie in Einkauf,
              Kontakten und Vorrat - nicht mehr als eigene Leiste ueber der
              Liste (Re-Critique 2026-09-27, D5). */ nothing}
        <div class="sr-only" role="status" aria-live="polite" id="tasks-reorder-announce"></div>
        <div class="split-view tasks-split">
        <div id="task-list" class="split-view__list" data-scroll-port="tasks">
          ${[1,2,3].map(() => html`
            <div class="widget-skeleton" style="margin-bottom:var(--space-2)">
              <div class="skeleton skeleton-line skeleton-line--medium" style="height:18px;margin-bottom:var(--space-3)"></div>
              <div class="skeleton skeleton-line skeleton-line--full" style="height:14px;margin-bottom:var(--space-2)"></div>
              <div class="skeleton skeleton-line skeleton-line--short" style="height:12px"></div>
            </div>`)}
        </div>
        ${foreign(splitViewDetailHtml({
          id: 'tasks',
          label: t('tasks.detailPaneLabel'),
          empty: { icon: 'list-checks', title: t('tasks.pickOne'), hint: t('tasks.pickOneHint') },
        }))}
        </div>
        ${readOnly() ? nothing : html`
        <button class="page-fab" id="fab-new-task" aria-label="${t('tasks.newTask')}" data-dock-label="${t('newLabel.tasks')}">
          <i data-lucide="plus" class="icon-xl" aria-hidden="true"></i>
        </button>`}
      </div>
    </div>
  `;
}
