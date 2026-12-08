/**
 * The areas of the page (PANELS), the path of an area and the markup of its panel.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { html } from 'lit-html';
import { t } from '/i18n.js';
import { foreign } from '/utils/lit-draw.ts';
import { HEALTH_ROUTES, HEALTH_OVERVIEW_ID } from '/utils/health-tabs.js';
import { emptyStateHTML } from '/utils/empty-state.js';
import { healthState } from './state.ts';

// Panel-Definitionen je Route. Icons folgen den Sub-Tab-Icons (health-tabs.js).
export const PANELS = () => [
  {
    route: '/health',
    icon: 'heart-pulse',
    titleKey: 'health.overview.title',
    emptyTitleKey: 'health.overview.emptyTitle',
    emptyDescKey: 'health.overview.emptyDesc',
  },
  {
    route: '/health/vitals',
    icon: 'activity',
    titleKey: 'health.vitals.title',
    emptyTitleKey: 'health.vitals.emptyTitle',
    emptyDescKey: 'health.vitals.emptyDesc',
  },
  {
    route: '/health/cycle',
    icon: 'droplet',
    titleKey: 'health.cycle.title',
    emptyTitleKey: 'health.cycle.emptyTitle',
    emptyDescKey: 'health.cycle.emptyDesc',
  },
  {
    route: '/health/fasting',
    icon: 'timer',
    titleKey: 'health.fasting.title',
    emptyTitleKey: 'health.fasting.emptyTitle',
    emptyDescKey: 'health.fasting.emptyDesc',
  },
  {
    route: '/health/meds',
    icon: 'pill',
    titleKey: 'health.meds.title',
    emptyTitleKey: 'health.meds.emptyTitle',
    emptyDescKey: 'health.meds.emptyDesc',
  },
  {
    route: '/health/prevention',
    icon: 'syringe',
    titleKey: 'health.prevention.title',
    emptyTitleKey: 'health.prevention.emptyTitle',
    emptyDescKey: 'health.prevention.emptyDesc',
  },
  {
    route: '/health/labs',
    icon: 'flask-conical',
    titleKey: 'health.labs.title',
    emptyTitleKey: 'health.labs.emptyTitle',
    emptyDescKey: 'health.labs.emptyDesc',
  },
  {
    route: '/health/activity',
    icon: 'dumbbell',
    titleKey: 'health.activity.title',
    emptyTitleKey: 'health.activity.emptyTitle',
    emptyDescKey: 'health.activity.emptyDesc',
  },
  {
    route: '/health/nutrition',
    icon: 'salad',
    titleKey: 'health.nutrition.title',
    emptyTitleKey: 'health.nutrition.emptyTitle',
    emptyDescKey: 'health.nutrition.emptyDesc',
  },
];

/** One panel definition of PANELS(). */
type HealthPanel = ReturnType<typeof PANELS>[number];

export function normalizeHealthPath(path: string) {
  // Zyklus deaktiviert → Deep-Link auf die Übersicht umleiten (kein leeres Panel).
  if (path === '/health/cycle' && !healthState.cycleEnabled) return '/health';
  if (path === '/health/fasting' && !healthState.fastingEnabled) return '/health';
  return HEALTH_ROUTES.includes(path) ? path : '/health';
}

export function panelMarkup(panel: HealthPanel, activeRoute: string) {
  const hidden = panel.route !== activeRoute;
  // Vitalwerte-Panel bekommt einen leeren Mount-Punkt (data-vitals-root), der von
  // mountVitals() befüllt wird; alle übrigen Panels bleiben Empty-State-Gerüste.
  const body = panel.route === '/health'
    ? html`<div class="health-overview" data-overview-root></div>`
    : panel.route === '/health/vitals'
    ? html`<div class="health-vitals" data-vitals-root></div>`
    : panel.route === '/health/cycle'
    ? html`<div class="health-cycle" data-cycle-root></div>`
    : panel.route === '/health/fasting'
    ? html`<div class="health-fasting" data-fasting-root></div>`
    : panel.route === '/health/meds'
    ? html`<div class="health-meds" data-meds-root></div>`
    : panel.route === '/health/prevention'
    ? html`<div class="health-prevention" data-prevention-root></div>`
    : panel.route === '/health/labs'
    ? html`<div class="health-labs" data-labs-root></div>`
    : panel.route === '/health/activity'
    ? html`<div class="health-activity" data-activity-root></div>`
    : panel.route === '/health/nutrition'
    ? html`<div class="health-nutrition" data-nutrition-root></div>`
    : foreign(emptyStateHTML({
      icon: panel.icon,
      title: t(panel.emptyTitleKey),
      description: t(panel.emptyDescKey),
    }));

  // Eigenes data-health-panel-Attribut statt des (per Frontend-Audit gesperrten)
  // Legacy-„data-panel": über diese Adresse findet die Seite ihr Panel.
  //
  // KEIN tabpanel MEHR (R10 G1): die Bereiche sind Orte mit eigener Adresse,
  // erreicht über die Liste „Alle Bereiche", nicht Tabs einer Leiste. Das Panel
  // ist ein benannter Abschnitt; sein Name ist die Überschrift darin.
  //
  // Die Überschrift bleibt UNSICHTBAR (Keine-sichtbare-Titelwiederholung,
  // DESIGN.md): am Desktop nennt die markierte Zeile links den Bereich, mobil
  // der Seitentitel (health-toolbar, syncHealthHeader). Sie hält die
  // Dokumentgliederung zwischen dem h1 der Seite und den h3 der Abschnitte.
  const titleId = `health-panel-title-${panel.route.split('/')[2] || HEALTH_OVERVIEW_ID}`;
  return html`
    <section class="health-panel" data-health-panel="${panel.route}"
             aria-labelledby="${titleId}" ?hidden=${hidden}>
      <h2 class="health-panel__title sr-only" id="${titleId}">${t(panel.titleKey)}</h2>
      ${body}
    </section>
  `;
}
