/**
 * Modul: Housekeeping
 * Zweck: Dashboard, chore management, reports, and housekeeping staff
 * Abhängigkeiten: /api.js, /i18n.js, /utils/html.js
 *
 * Entry of the housekeeping page: render() and __test. The parts are ordered from the bottom up
 * (a part imports only parts before it): state.ts, common.ts, access.ts, data.ts, visit-actions.ts, session-actions.ts, task-actions.ts, views/visit-row.ts, views/tasks.ts, views/dashboard.ts, views/reports.ts, dialogs/staff-read.ts, views/staff.ts, dialogs/task-create.ts, dialogs/task-edit.ts, dialogs/visit-edit.ts, dialogs/visit-report.ts, dialogs/staff.ts, shell.ts, deep-link.ts, test-hooks.ts, this entry. A lower part
 * redraws the page or opens a dialog of a higher one through `housekeepingHooks` (state.ts), which
 * this entry installs.
 */

import { t } from '/i18n.js';
import { renderSkeletonList } from '/utils/skeleton.js';
import { mountLoadError } from '/utils/empty-state.js';
import { housekeepingHooks } from './state.ts';
import { loadData } from './data.ts';
import { renderTasks } from './views/tasks.ts';
import { openTaskCreateModal } from './dialogs/task-create.ts';
import { openTaskEditModal } from './dialogs/task-edit.ts';
import { openVisitEditModal } from './dialogs/visit-edit.ts';
import { openVisitReportModal } from './dialogs/visit-report.ts';
import { openStaffModal } from './dialogs/staff.ts';
import { renderShell, renderCurrentTab } from './shell.ts';
import { openVisitFromDeepLink } from './deep-link.ts';

// The hooks of state.ts (housekeepingHooks): lower parts redraw and open dialogs through them.
housekeepingHooks.renderCurrentTab = renderCurrentTab;
housekeepingHooks.openStaffModal = openStaffModal;
housekeepingHooks.openVisitEditModal = openVisitEditModal;
housekeepingHooks.renderTasks = renderTasks;
housekeepingHooks.openTaskCreateModal = openTaskCreateModal;
housekeepingHooks.openTaskEditModal = openTaskEditModal;
housekeepingHooks.openVisitReportModal = openVisitReportModal;

export { __test } from './test-hooks.ts';

export async function render(container: HTMLElement, { signal }: { signal?: AbortSignal } = {}) {
  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', `
    <section class="housekeeping-page app-page app-page--dashboard app-page--columns housekeeping-page--loading" data-composition="dashboard" aria-busy="true">
      ${renderSkeletonList({ rows: 6, lines: 2 })}
    </section>
  `);
  try {
    await loadData();
    renderShell(container);
    const editVisitId = new URLSearchParams(window.location.search).get('editVisit');
    if (editVisitId) await openVisitFromDeepLink(editVisitId, container, signal);
  } catch (err) {
    // Vorher: Leerzustands-Markup ohne Rolle, ohne Ausweg - und als Erklaerung
    // der rohe `err.message`. Der ist bei allen Routen das unlokalisierte
    // englische „Internal server error." und hatte in einer uebersetzten
    // Oberflaeche nichts zu suchen. `mountLoadError` zeigt stattdessen den
    // sprachneutralen Statuscode und erzwingt den Wiederholen-CTA.
    container.replaceChildren();
    container.insertAdjacentHTML('beforeend',
      '<section class="housekeeping-page app-page app-page--dashboard app-page--columns" data-composition="dashboard"></section>');
    mountLoadError(container.querySelector<HTMLElement>('.housekeeping-page')!, {
      title: t('housekeeping.loadError'),
      description: t('common.loadErrorDescription'),
      error: err,
      retryLabel: t('common.retry'),
      onRetry: () => render(container, { signal }),
    });
  }
}
