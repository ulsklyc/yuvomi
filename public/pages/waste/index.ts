/**
 * Page: Waste collection (#1063)
 * Purpose: manage waste types and their pickup schedules (weekly, monthly on a
 *          fixed day or on the n-th weekday), move or skip a single calculated
 *          occurrence, record one-off pickups, show upcoming pickups, import
 *          an ICS file once or subscribe to an ICS URL, and set the personal
 *          pickup reminders. Endpoints: /waste/types, /schedules (with
 *          .../overrides), /pickups, /occurrences, /import/preview and
 *          /import/commit, /sources, /reminder-settings. The Dashboard widget
 *          lives in utils/dashboard-widgets.ts, the Calendar layer in
 *          pages/calendar/.
 *
 * Entry of the waste page: render() and __test. The parts are ordered from the bottom up (a
 * part imports only parts before it): constants, dates, state, common, data, the views, the
 * page mode with its reload, the type actions, the dialogs, the occurrence actions, the deep
 * link, the shell, the test hooks, this entry. A lower part reloads the page or opens a
 * dialog of a higher one through `wasteHooks` (state.ts), which this entry installs.
 */

import { t } from '/i18n.js';
import { mountLoadError } from '/utils/empty-state.ts';
import { createPageController } from '/utils/page-lifecycle.ts';
import { state, resetState, wasteState, wasteHooks } from './state.ts';
import { loadData } from './data.ts';
import { renderUpcoming } from './views/upcoming.ts';
import { renderTypes } from './views/types.ts';
import { renderSources } from './views/sources.ts';
import { applyPageMode, reloadAndRender } from './page-mode.ts';
import { bindEvents, renderPage } from './shell.ts';
import { applyDeepLink, deepLinkNeedsExpand, parseDeepLinkParams } from './deep-link.ts';
import { openImportWizard } from './dialogs/import-wizard.ts';
import { openTypeModal } from './dialogs/type.ts';
import { openScheduleModal } from './dialogs/schedule.ts';

// The hooks of state.ts (wasteHooks): lower parts reload and open dialogs through them.
wasteHooks.reloadAndRender = reloadAndRender;
wasteHooks.openImportWizard = openImportWizard;
wasteHooks.openTypeModal = openTypeModal;
wasteHooks.openScheduleModal = openScheduleModal;

export { __test } from './test-hooks.ts';

export async function render(container: HTMLElement, { signal: routeSignal = null }: { signal?: AbortSignal | null } = {}) {
  // Two axes, one controller (#976/#977, same idiom as dashboard.js): the
  // router's own signal falls when this page is left; this page's own
  // controller falls on its NEXT render() (a rapid back-and-forth navigation
  // before the first load() resolves). Everything this render wires hangs off
  // `signal`, not the module field - a superseded render must never register
  // against a newer one's controller.
  if (routeSignal?.aborted) return;
  wasteState._pageController?.abort();
  const controller = createPageController(routeSignal);
  wasteState._pageController = controller;
  const { signal } = controller;

  wasteState._container = container;
  resetState();
  renderPage();
  wasteState._container!.querySelector('.waste-page')?.classList.add('waste-page--loading');
  bindEvents();

  await loadData();
  // A stale load: the page was left, or a second render() already started,
  // while this one's requests were in flight (M-13 der Auditrunde -
  // `waste.js` ignorierte bisher als einzige Seite ausser dashboard.js den
  // Lebenszyklus-Vertrag aus shell/router/render-page.ts; ein spaetes Zurueckkommen liess die
  // AELTERE Antwort die FRISCHERE ueberschreiben). Draw nothing for it.
  if (signal.aborted) return;
  state.loading = false;

  if (state.error) {
    wasteState._container!.querySelector('.waste-page')?.classList.remove('waste-page--loading');
    const host = wasteState._container!.querySelector<HTMLElement>('#waste-upcoming-list');
    if (host) mountLoadError(host, { title: t('waste.loadErrorTitle'), error: state.error, onRetry: () => reloadAndRender() });
    return;
  }

  // A deep link into a date beyond each type's own visible row must not land
  // on a hidden one - expand the "rest" disclosure first if it lives there.
  if (deepLinkNeedsExpand(state.occurrences, parseDeepLinkParams(window.location.search))) {
    state.upcomingExpanded = true;
  }
  renderUpcoming();
  renderTypes();
  renderSources();
  applyPageMode();
  applyDeepLink();
}
