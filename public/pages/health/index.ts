/**
 * Entry of the health page: render() and update(), the only module the router loads.
 * The parts beside it are layered from the bottom up, and a part imports only parts of a
 * lower layer: state.ts (module state, `healthState`, and `healthHooks`), the shared
 * helpers (common, access, format, charts, panels, ui-parts), the area models
 * (views/*-model.ts), the dialogs (dialogs/), the areas (views/), the overview, the
 * navigation (areas-nav, area-status, detail-chrome, fab), and this entry. A lower part
 * that has to reload or draw a higher area calls it through `healthHooks`, which this
 * entry installs, so no runtime import runs upwards. Fasting (views/fasting.ts) loads on
 * demand from views/fasting-mount.ts.
 */

import { html } from 'lit-html';
import { t } from '/i18n.js';
import { draw, foreign } from '/utils/lit-draw.ts';
import { createPageFab } from '/utils/fab.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { HEALTH_OVERVIEW_ID, healthAddress, healthAreaId, healthAreaRoute, legacyHealthTabPath } from '/utils/health-tabs.ts';
import { mountMasterDetail, splitViewDetailHtml } from '/utils/master-detail.ts';
import { HEALTH_PERSON_EVENT } from '/utils/health-person.ts';
import { healthState, healthHooks } from './state.ts';
import type { HealthUser } from './types.ts';
import { PANELS, normalizeHealthPath, panelMarkup } from './panels.ts';
import { isPhone } from './charts.ts';
import { cycle } from './views/cycle-model.ts';
import { loadCareGrants, loadHealthPrefs, loadVisibilityDefaults, readOnlyLatch } from './access.ts';
import { emptyHistory, meds } from './views/meds-model.ts';
import { overview } from './views/overview-model.ts';
import { activity } from './views/activity-model.ts';
import { labs } from './views/labs-model.ts';
import { prevention } from './views/prevention-model.ts';
import { nutrition } from './views/nutrition-model.ts';
import { vitals } from './vitals-state.ts';
import { PRIORITY_WAIT_MS, isAvailableArea, isSplitNow, prioritySkeletonMarkup, syncHoists, syncPriorityRegion, watchHoists } from './detail-chrome.ts';
import { refreshAllAreaStatuses } from './area-status.ts';
import { fitHealthFabSlot } from './fab.ts';
import { watchPhoneQuery } from './views/vitals-cards.ts';
import { deleteVitalWithUndo, mountVitals, reloadVitals, reloadVitalsAfterSave, renderVitalsShell } from './views/vitals.ts';
import { reloadMedViews, reloadMeds, renderMedsShell } from './views/meds.ts';
import { refreshLabs, reloadLabs, renderLabsShell } from './views/labs.ts';
import { reloadActivity, renderActivityShell } from './views/activity.ts';
import { reloadPrevention, renderPreventionShell } from './views/prevention.ts';
import { reloadNutrition, renderNutritionShell } from './views/nutrition.ts';
import { reloadCycle, renderCycleShell } from './views/cycle.ts';
import { healthToolsHtml, openHealthExport } from './views/overview-tiles.ts';
import { reloadOverview, renderOverviewShell } from './views/overview.ts';
import { activateArea, areasNavMarkup, detailHeadEl, placePanels, syncHealthHeader, wireAreasNav } from './areas-nav.ts';
import { navigate } from '/shell/navigation.ts';

// The hooks of state.ts (healthHooks): lower parts reload and draw an area through them.
healthHooks.reloadVitals = reloadVitals;
healthHooks.reloadVitalsAfterSave = reloadVitalsAfterSave;
healthHooks.deleteVitalWithUndo = deleteVitalWithUndo;
healthHooks.renderVitalsShell = renderVitalsShell;
healthHooks.retryVitals = mountVitals;
healthHooks.reloadMedViews = reloadMedViews;
healthHooks.reloadMeds = reloadMeds;
healthHooks.renderMedsShell = renderMedsShell;
healthHooks.reloadLabs = reloadLabs;
healthHooks.refreshLabs = refreshLabs;
healthHooks.renderLabsShell = renderLabsShell;
healthHooks.reloadActivity = reloadActivity;
healthHooks.renderActivityShell = renderActivityShell;
healthHooks.reloadPrevention = reloadPrevention;
healthHooks.renderPreventionShell = renderPreventionShell;
healthHooks.reloadNutrition = reloadNutrition;
healthHooks.renderNutritionShell = renderNutritionShell;
healthHooks.reloadCycle = reloadCycle;
healthHooks.renderCycleShell = renderCycleShell;
healthHooks.reloadOverview = reloadOverview;
healthHooks.renderOverviewShell = renderOverviewShell;

export { __test } from './test-hooks.ts';

export async function render(container: HTMLElement, ctx: { user?: HealthUser | null; signal?: AbortSignal } = {}) {
  healthState._container = container;
  healthState.md = null;
  healthState._panelsHost = null;
  healthState._activeArea = null;
  healthState._wantedArea = null;
  healthState._overviewScroll = 0;
  healthState._pushedFromOverview = false;
  healthState._statusesRequested = false;
  healthState._statusGen += 1;
  healthState._statusRevealPending = true;
  healthState._statusReveal = null;
  healthState.healthUser = ctx.user ?? healthState.healthUser;
  vitals.meId = ctx.user?.id ?? vitals.meId;
  vitals.root = null;
  vitals.loaded = false;
  meds.meId = ctx.user?.id ?? meds.meId;
  meds.root = null;
  meds.loaded = false;
  meds.history = emptyHistory(meds.personId);
  labs.meId = ctx.user?.id ?? labs.meId;
  labs.root = null;
  labs.loaded = false;
  prevention.meId = ctx.user?.id ?? prevention.meId;
  prevention.root = null;
  prevention.loaded = false;
  activity.meId = ctx.user?.id ?? activity.meId;
  activity.root = null;
  activity.loaded = false;
  cycle.meId = ctx.user?.id ?? cycle.meId;
  cycle.root = null;
  cycle.loaded = false;
  overview.meId = ctx.user?.id ?? overview.meId;
  overview.root = null;
  overview.loaded = false;
  nutrition.meId = ctx.user?.id ?? nutrition.meId;
  nutrition.root = null;
  nutrition.loaded = false;
  await Promise.all([loadHealthPrefs(), loadCareGrants(), loadVisibilityDefaults()]);
  // Left while it waited: `location` and the history entry already belong to the next page.
  if (ctx.signal?.aborted) return;

  // ALTE ADRESSEN LEBEN WEITER. `/health?tab=<bereich>` (Lesezeichen aus der
  // Tab-Zeit) und ein Bereich, den es für dieses Konto nicht gibt (Zyklus aus,
  // Fasten ohne Fähigkeit), landen per replaceState auf ihrer Adresse - die
  // Zeile links und die Adresse oben nennen danach dasselbe.
  const legacy = legacyHealthTabPath(location);
  if (legacy) history.replaceState({ ...(history.state ?? {}), path: legacy }, '', legacy);
  const activeRoute = normalizeHealthPath(window.location.pathname);
  if (activeRoute !== window.location.pathname) {
    const fixed = `${activeRoute}${location.search}${location.hash}`;
    history.replaceState({ ...(history.state ?? {}), path: fixed }, '', fixed);
  }
  const panels = PANELS().filter((panel) => (healthState.cycleEnabled || panel.route !== '/health/cycle') && (healthState.fastingEnabled || panel.route !== '/health/fasting'));

  // Auf dem Telefon kommt vor der Bereichsliste gleich Inhalt (health-hoist.js):
  // die Region steht deshalb vom ersten Bild an, mit Skelett (R18, #1770).
  healthState._priorityPending = activeRoute === '/health' && isPhone();
  const priorityPending = healthState._priorityPending;

  draw(container, html`
    <div class="health-page app-page app-page--dashboard app-page--list-detail" data-composition="dashboard">
      <!-- Kanonischer Modulkopf. Am Desktop und auf der Übersicht trägt er den
           Modulnamen; mobil in einem Bereich den Rückweg und den Bereichsnamen
           (syncHealthHeader). Die Tab-Leiste darunter ist entfallen (R10 G1). -->
      <header class="page-toolbar page-toolbar--title-tools health-toolbar">
        <a class="health-toolbar__back" href="/health" hidden>
          <i data-lucide="chevron-left" class="health-toolbar__back-icon" aria-hidden="true"></i><span>${t('nav.health')}</span>
        </a>
        <h1 class="page-toolbar__title">${t('nav.health')}</h1>
        <!-- DIE PERSONENWAHL HAT EINEN ORT (R23, G5 P2): rechts in der
             Titelzeile, auf der Uebersicht und in jedem Bereich, in jeder
             Breite (health-hoist.js). Der Bereichskopf bleibt dadurch
             einzeilig wie die Uebersicht. -->
        <div class="health-toolbar__person" data-health-person-slot></div>
        <!-- Eigener Traeger im Slot: am Desktop dockt der Router den
             Primaerknopf in denselben Slot (dieselbe Lehre wie shopping-tools). -->
        <div class="page-toolbar__actions"><span class="health-toolbar__tools" id="health-tools">${foreign(healthToolsHtml())}</span></div>
      </header>
      <div class="split-view health-split">
        <div class="split-view__list page-scrollport health-browse" data-scroll-port="health">
          <!-- Schmal: die Buehne eines Bereichs, ueber der Liste; die der
               Uebersicht steht darunter (areas-nav.ts, placePanels). -->
          <div class="health-stage" data-health-area-stage></div>
          <!-- Telefon-Uebersicht: Person, Heute faellig und Schnell erfassen
               VOR der Bereichsliste (health-hoist.js, R14 P3). Die h2 steht
               vor dem Umzugsziel, nicht darin: die Karten bringen ihre h3 mit,
               ohne sie folgten sie direkt auf das h1. -->
          <section class="health-priority-region" aria-labelledby="health-priority-title" ?data-health-priority-pending=${priorityPending}>
            <h2 class="sr-only" id="health-priority-title">${t('common.today')}</h2>
            <div class="health-priority" data-health-priority></div>
            ${prioritySkeletonMarkup()}
          </section>
          ${areasNavMarkup()}
          <div class="health-stage" data-health-stage></div>
        </div>
        ${foreign(splitViewDetailHtml({
          id: 'health',
          label: t('nav.health'),
          empty: { icon: 'heart-pulse', title: t('health.overview.areasPick') },
        }))}
      </div>
    </div>
  `);

  const page = container.querySelector('.health-page')!;
  healthState._panelsHost = document.createElement('div');
  healthState._panelsHost.className = 'health-panels';
  draw(healthState._panelsHost, html`${panels.map((panel) => panelMarkup(panel, activeRoute))}`, 'beforeend');
  container.querySelector('[data-health-stage]')!.appendChild(healthState._panelsHost);
  healthState._detailHead = detailHeadEl();
  // Die Menue-Verdrahtung haengt DELEGIERT an einer Wurzel (popover-menu.js):
  // eine umgezogene Pille braucht sie an ihrem neuen Ort (health-hoist.js).
  for (const slot of [
    container.querySelector<HTMLElement>('[data-health-person-slot]'),
    container.querySelector<HTMLElement>('[data-health-priority]'),
  ]) installPopoverMenus(slot!);
  container.querySelector<HTMLElement>('#health-tools')?.addEventListener('click', (event: MouseEvent) => {
    if ((event.target as HTMLElement).closest('[data-action="health-export"]')) openHealthExport();
  });
  watchHoists();
  watchPhoneQuery();

  // Der Riegel EINMAL je Seitenaufbau, am Seiten-Root: die Panels darunter
  // werden bei jedem Personen-/Tabwechsel neu gebaut, dieser Knoten nicht.
  // Nicht am FAB: den hebt der Router aus dem Container in die Shell
  // (adoptPageFab, #634) - dort greifen `setPageFabAction({hidden})` oben, die
  // CSS-Regel an `html[data-module-readonly]` und `triggerPageFab()` fuer den
  // `n`-Kurzbefehl.
  page.addEventListener('click', readOnlyLatch, true);

  healthState._fab = createPageFab({ id: 'health-fab', dockLabel: t('newLabel.healthVitals') });
  page.appendChild(healthState._fab);
  // Der Router dockt den Knopf erst NACH dem Aufbau an (adoptPageFab). Der
  // Platz wird im selben Zug gemessen - der Beobachter laeuft vor dem Malen,
  // sonst stuende er erst nach dem Laden der Daten, und die Personenwahl
  // spraenge doch noch einmal (R24, G5 P2-3).
  const actionsSlot = container.querySelector('.health-toolbar > .page-toolbar__actions');
  if (actionsSlot && typeof MutationObserver === 'function') {
    const slotWatch = new MutationObserver(() => fitHealthFabSlot());
    slotWatch.observe(actionsSlot, { childList: true });
    ctx.signal?.addEventListener('abort', () => slotWatch.disconnect(), { once: true });
  }

  const signal = ctx.signal;
  if (healthState._priorityPending) {
    const giveUp = setTimeout(() => {
      if (!healthState._priorityPending) return;
      healthState._priorityPending = false;
      syncPriorityRegion();
    }, PRIORITY_WAIT_MS);
    signal?.addEventListener('abort', () => clearTimeout(giveUp), { once: true });
  }
  wireAreasNav(signal);
  // Eine Personenwahl irgendwo im Modul (auch im Fasten) setzt die Zeilen der
  // Bereichsliste neu: fremd leer, zurueck bei mir wieder mit Status (D4).
  window.addEventListener(HEALTH_PERSON_EVENT, () => {
    if (healthState._statusesRequested) refreshAllAreaStatuses();
  }, { signal });
  // Back and forward between two entries of one area: the address may name another person
  // (`?person=`), and the part below draws the same choice only when narrow (#1951).
  window.addEventListener('popstate', () => {
    const id = healthAreaId(location.pathname);
    if (id && id === healthState._activeArea && isSplitNow()) activateArea(id);
  }, { signal });
  healthState.md = mountMasterDetail({
    root: container.querySelector('.health-split') as HTMLElement,
    signal,
    address: healthAddress,
    // `/health` wählt die Übersicht - eine Adresse ohne Auswahl gibt es hier
    // nicht, also auch nichts vorzuwählen.
    preselect: false,
    // Schmal ist die Übersicht selbst die Liste: ein Bereich wird eine eigene
    // Seite (Push über den Router), kein Blatt über ihr.
    narrow: 'accordion',
    renderDetail: (id) => {
      if (!isAvailableArea(id)) return false;
      placePanels();
      activateArea(id);
      return undefined;
    },
    openNarrow: (id) => {
      healthState._pushedFromOverview = healthState._activeArea === HEALTH_OVERVIEW_ID && id !== HEALTH_OVERVIEW_ID;
      navigate(healthAreaRoute(id));
    },
    onNarrowSync: (id) => {
      placePanels();
      activateArea(isAvailableArea(id) ? id : HEALTH_OVERVIEW_ID);
    },
    onModeChange: ({ selectedId }) => {
      placePanels();
      if (selectedId) activateArea(selectedId);
      syncHealthHeader();
      syncHoists();
    },
  });

  // Schmal zeichnet der Baustein nichts: die Adresse gilt trotzdem.
  if (!isSplitNow()) {
    placePanels();
    activateArea(healthAreaId(activeRoute) ?? HEALTH_OVERVIEW_ID);
  }
  syncHealthHeader();
}

// Soft-Navigation zwischen Bereichen (vom Router aufgerufen, wenn das Modul
// bereits gerendert ist: Links in der Übersicht, „‹ Gesundheit", Kurzbefehle).
// Die Auswahl läuft über den Baustein, damit Markierung und Adresse eins
// bleiben. Rückgabe false erzwingt volles Rendern.
export async function update({ path, user }: { path?: string; user?: HealthUser | null } = {}) {
  if (!healthState._container?.isConnected || !healthState.md) return false;
  if (user?.id) healthState.healthUser = user;
  if (user?.id) { vitals.meId = user.id; meds.meId = user.id; labs.meId = user.id; activity.meId = user.id; cycle.meId = user.id; overview.meId = user.id; prevention.meId = user.id; nutrition.meId = user.id; }
  // Die alten Adressen auch hier: ein Zurueck auf einen Verlaufseintrag
  // `/health?tab=labs` aus der Tab-Zeit (oder ein Link darauf, waehrend die
  // Seite steht) kommt als Soft-Navigation an, nicht ueber render(). Ohne
  // diese Stelle zeigte die Seite die Uebersicht, und oben stuende `?tab=`.
  const legacy = legacyHealthTabPath(location);
  if (legacy) history.replaceState({ ...(history.state ?? {}), path: legacy }, '', legacy);
  const activeRoute = normalizeHealthPath(legacy ? window.location.pathname : (path || window.location.pathname));
  if (activeRoute !== window.location.pathname) {
    const fixed = `${activeRoute}${location.search}${location.hash}`;
    history.replaceState({ ...(history.state ?? {}), path: fixed }, '', fixed);
  }
  const id = healthAreaId(activeRoute) ?? HEALTH_OVERVIEW_ID;
  const stands = healthState._activeArea === id;
  // Auch schmal ueber den Baustein: er merkt sich die Auswahl, und wird das
  // Fenster breiter, steht rechts genau dieser Bereich.
  healthState.md.select(id, { history: 'none' });
  // The part draws a new choice only; the same area with another `?person=` is none.
  if (stands) activateArea(id);
  return true;
}
