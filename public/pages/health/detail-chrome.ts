/**
 * The priority region and the hoisted header parts of the detail column.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { html } from 'lit-html';
import { HEALTH_AREAS, HEALTH_OVERVIEW_ID, healthAreaRoute } from '/utils/health-tabs.js';
import { hoistPlan, applyHoistPlan } from '/utils/health-hoist.js';
import { healthState } from './state.ts';
import { isPhone } from './charts.ts';

/**
 * Steht die Detailspalte? Dieselbe Frage wie `md.isSplit()`, aber ohne das
 * Handle: der Baustein zeichnet eine Adress-Auswahl schon WÄHREND
 * mountMasterDetail() (renderDetail), bevor `md` zugewiesen ist.
 */
export function isSplitNow() {
  const detail = healthState._container?.querySelector('.health-split > .split-view__detail');
  return Boolean(detail?.isConnected) && getComputedStyle(detail!).display !== 'none';
}
/**
 * So lange haelt die Region hoechstens ihre Marke. Solange sie wartet, steht
 * die Bereichsliste unsichtbar an ihrem Platz (health.css, R22 D4) - ein
 * haengender Abruf duerfte die Navigation nicht verbergen.
 */
export const PRIORITY_WAIT_MS = 4000;

export function prioritySkeletonMarkup() {
  return html`<div class="health-priority-skeleton" data-health-priority-skeleton aria-hidden="true">
              <div class="skeleton-card health-priority-skeleton__card health-priority-skeleton__card--due">
                <div class="skeleton skeleton-line skeleton-line--title"></div>
                <div class="skeleton skeleton-line skeleton-line--medium"></div>
                <div class="skeleton skeleton-line skeleton-line--full"></div>
              </div>
            </div>`;
}

/** Die Marke an der Region nachfuehren und die Hoehe des Inhalts merken. */
export function syncPriorityRegion() {
  const region = healthState._container?.querySelector('.health-priority-region');
  const slot = region?.querySelector('[data-health-priority]');
  if (!region || !slot) return;
  const filled = slot.children.length > 0;
  const overviewActive = (healthState._activeArea ?? HEALTH_OVERVIEW_ID) === HEALTH_OVERVIEW_ID;
  if (filled || !overviewActive || !isPhone()) healthState._priorityPending = false;
  region.toggleAttribute('data-health-priority-pending', healthState._priorityPending);
  const skeleton = region.querySelector<HTMLElement>('[data-health-priority-skeleton]');
  if (skeleton && healthState._priorityPending && healthState._priorityHeight > 0) skeleton.style.minBlockSize = `${healthState._priorityHeight}px`;
  if (filled && typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      if (!slot.isConnected || slot.children.length === 0) return;
      const height = slot.getBoundingClientRect().height;
      if (height > 0) healthState._priorityHeight = Math.round(height);
    });
  }
}

/* Personenwahl und „Heute" an ihren Ort je Darstellung (health-hoist.js). */
export function syncHoists() {
  if (!healthState._container?.isConnected || !healthState._panelsHost) return;
  const split = isSplitNow();
  const overviewActive = (healthState._activeArea ?? HEALTH_OVERVIEW_ID) === HEALTH_OVERVIEW_ID;
  const route = healthAreaRoute(healthState._activeArea ?? HEALTH_OVERVIEW_ID);
  const panel = [...healthState._panelsHost.querySelectorAll<HTMLElement>('[data-health-panel]')].find((p) => p.dataset.healthPanel === route) ?? null;
  applyHoistPlan(hoistPlan({ split, overview: overviewActive, phone: isPhone() }), {
    panel,
    slots: {
      toolbar: healthState._container.querySelector('[data-health-person-slot]'),
      priority: healthState._container.querySelector('[data-health-priority]'),
    },
  });
  syncPriorityRegion();
  // Die eigenen Umzuege sind keine Neubauten der Panels.
  healthState._hoistObserver?.takeRecords();
}
export function watchHoists() {
  healthState._hoistObserver?.disconnect();
  healthState._hoistObserver = null;
  if (typeof MutationObserver !== 'function' || !healthState._panelsHost) return;
  healthState._hoistObserver = new MutationObserver(() => {
    if (healthState._hoistQueued) return;
    healthState._hoistQueued = true;
    queueMicrotask(() => { healthState._hoistQueued = false; syncHoists(); });
  });
  healthState._hoistObserver.observe(healthState._panelsHost, { childList: true, subtree: true });
}

/** Welche Panels es gibt, hängt an den Voreinstellungen (Zyklus, Fasten). */
export function isAvailableArea(id: string) {
  return HEALTH_AREAS({ cycleEnabled: healthState.cycleEnabled, fastingEnabled: healthState.fastingEnabled }).some((a) => a.id === id);
}
