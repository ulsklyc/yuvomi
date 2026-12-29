/**
 * Master-detail navigation: the area list, the detail head and activating an area.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { t } from '/i18n.js';
import { html } from 'lit-html';
import { safeUrl } from '/utils/safe-url.ts';
import { draw, elementsOf } from '/utils/lit-draw.ts';
import { swapContent, swapRegion } from '/utils/content-swap.ts';
import { HEALTH_AREAS, HEALTH_OVERVIEW_ID, healthAreaRoute, rememberHealthRoute } from '/utils/health-tabs.ts';
import { healthState } from './state.ts';
import { isSplitNow, syncHoists } from './detail-chrome.ts';
import { refreshAllAreaStatuses, refreshAreaStatus } from './area-status.ts';
import { updateHealthFab } from './fab.ts';
import { maybeMountVitals } from './views/vitals.ts';
import { maybeMountMeds } from './views/meds.ts';
import { maybeMountLabs } from './views/labs.ts';
import { maybeMountActivity } from './views/activity.ts';
import { maybeMountPrevention } from './views/prevention.ts';
import { maybeMountNutrition } from './views/nutrition.ts';
import { maybeMountCycle } from './views/cycle.ts';
import { maybeMountFasting } from './views/fasting-mount.ts';
import { maybeMountOverview } from './views/overview.ts';
import { navigate } from '/shell/navigation.ts';

/** One row of the area list (utils/health-tabs.ts). */
type HealthArea = ReturnType<typeof HEALTH_AREAS>[number];

// ========================================================
// NAVIGATION: UEBERSICHT + ALLE BEREICHE (R10 G1)
// ========================================================
//
// Die neun Tabs sind weg. Die Seite ist Liste + Detail (utils/master-detail.ts):
//
//   - LISTE: „Übersicht" und darunter „Alle Bereiche" - je Zeile Icon, Name und
//     der letzte Wert/Status des Bereichs (Muster Apple Health „Durchsuchen").
//   - DETAIL: das Panel des gewählten Bereichs. Die Auswahl IST die Adresse
//     (`/health/<bereich>`, `/health` = Übersicht; healthAddress in
//     health-tabs.js), Klick = pushState, Zurück/Vor verbraucht der Baustein.
//
// Ab der Split-Schwelle stehen beide nebeneinander. Darunter schiebt ein
// Bereich die Übersicht weg (Push): das Panel steht allein, der Kopf trägt
// „‹ Gesundheit" und den Bereichsnamen. Auf der Übersicht steht die Liste
// über der Zusammenfassung - mobil lagen fünf von neun Tabs unsichtbar hinter
// einem Querscroll (A6 P1-1), die Bereiche sind jetzt das Erste, was man sieht.
//
// WO DIE PANELS WOHNEN: in EINEM Wirt (`.health-panels`), der zwischen zwei
// Stellen umzieht - im Split in die Detailspalte des Bausteins, darunter in die
// Bühne (`.health-stage`) im Scrollport. Umziehen statt neu bauen: die Panels
// halten Zustand (Person, Zeitraum, offene Diagramme), und die Detailspalte ist
// unter der Schwelle `display: none` (layout.css) - dort kann nichts stehen.
//
// SCHMAL HAT JEDE EBENE IHRE EIGENE BÜHNE (#2361): die der Übersicht steht
// unter der Bereichsliste, die eines Bereichs darüber. Mit einer einzigen Bühne
// sprang sie beim Wechsel an eine andere Stelle (Layout-Shift 0,64 bei
// 390x844, auch im Seitenübergang). Die leere ist nicht da (`:empty`).


function areaRowMarkup(area: HealthArea) {
  return html`
    <li>
      <a class="list-row health-area-row" href=${safeUrl(area.route)} data-md-id="${area.id}">
        <span class="health-area-row__icon" aria-hidden="true"><i data-lucide="${area.icon}"></i></span>
        <span class="list-row__main health-area-row__main">
          <span class="list-row__name health-area-row__name">${t(area.labelKey)}</span>
          <span class="list-row__meta health-area-row__status" data-health-area-status="${area.id}"></span>
        </span>
        <i data-lucide="chevron-right" class="health-area-row__chevron" aria-hidden="true"></i>
      </a>
    </li>`;
}

export function areasNavMarkup() {
  const [overviewArea, ...rest] = HEALTH_AREAS({ cycleEnabled: healthState.cycleEnabled, fastingEnabled: healthState.fastingEnabled });
  // Die Übersicht als eigene Zeile nur am Desktop (health.css): mobil IST die
  // Seite, auf der die Liste steht, die Übersicht - eine Zeile zu ihr wäre
  // ein Link auf sich selbst.
  return html`
    <nav class="health-areas" aria-label="${t('nav.health')}" ?data-health-status-pending=${Boolean(healthState._statusRevealPending)}>
      <ul class="row-divided health-areas__group health-areas__overview" role="list">${areaRowMarkup(overviewArea)}</ul>
      <h2 class="health-areas__title u-section-title" id="health-areas-title">${t('health.overview.areasTitle')}</h2>
      <ul class="row-divided health-areas__group health-areas__list" role="list" aria-labelledby="health-areas-title">${rest.map(areaRowMarkup)}</ul>
    </nav>`;
}

/** Seitentitel und Rückweg: mobil im Bereich „‹ Gesundheit" + Bereichsname. */
export function syncHealthHeader() {
  const toolbar = healthState._container?.querySelector('.health-toolbar');
  if (!toolbar) return;
  const pushed = Boolean(healthState._activeArea) && healthState._activeArea !== HEALTH_OVERVIEW_ID && !isSplitNow();
  const area = HEALTH_AREAS({ cycleEnabled: healthState.cycleEnabled, fastingEnabled: healthState.fastingEnabled }).find((a) => a.id === healthState._activeArea);
  const title = pushed && area ? t(area.labelKey) : t('nav.health');
  const heading = toolbar.querySelector('.page-toolbar__title');
  // NUR SCHREIBEN, WENN SICH ETWAS ÄNDERT: der Kopf-Beobachter der Shell
  // (collapsing-header.ts) sieht jede Mutation in diesem Teilbaum und misst neu.
  if (heading && heading.textContent !== title) heading.textContent = title;
  const back = toolbar.querySelector<HTMLElement>('.health-toolbar__back');
  if (back && back.hidden === pushed) back.hidden = !pushed;
  healthState._container!.querySelector('.health-page')?.toggleAttribute('data-health-pushed', pushed);
}

/** Den Panel-Wirt an die Stelle der aktuellen Darstellung hängen. */
export function placePanels() {
  if (!healthState._panelsHost || !healthState._container) return;
  const split = isSplitNow();
  const target = split
    ? healthState._container.querySelector('.split-view__detail [data-md-body]')
    : healthState._container.querySelector((healthState._activeArea ?? HEALTH_OVERVIEW_ID) === HEALTH_OVERVIEW_ID
      ? '[data-health-stage]'
      : '[data-health-area-stage]');
  if (!target || healthState._panelsHost.parentElement === target) return;
  // Der Detailkopf gehoert nur der Detailspalte (R14 P6, A8 P2-2).
  if (split && healthState._detailHead) target.replaceChildren(healthState._detailHead, healthState._panelsHost);
  else target.replaceChildren(healthState._panelsHost);
}
export function detailHeadEl() {
  return elementsOf(html`
    <header class="split-view__detail-head health-detail-head">
      <span class="health-area-row__icon health-detail-head__seal" aria-hidden="true" data-health-detail-seal></span>
      <p class="split-view__detail-title health-detail-head__title" aria-hidden="true" data-health-detail-title></p>
    </header>`)[0];
}

function syncDetailHead() {
  if (!healthState._detailHead) return;
  const area = HEALTH_AREAS({ cycleEnabled: healthState.cycleEnabled, fastingEnabled: healthState.fastingEnabled }).find((a) => a.id === healthState._activeArea);
  if (!area) return;
  // DIE UEBERSICHT TRAEGT KEINEN KOPF (R24, Critique G5 P2-2): „Übersicht"
  // stand links markiert, rechts noch einmal als Kopf und darueber der
  // Seitentitel „Gesundheit". Ein Bereich nennt sich - die Uebersicht ist die
  // Wurzel und beginnt mit ihrem Inhalt.
  const overviewHead = area.id === HEALTH_OVERVIEW_ID;
  if (healthState._detailHead.hidden !== overviewHead) healthState._detailHead.hidden = overviewHead;
  const title = healthState._detailHead.querySelector('[data-health-detail-title]');
  if (title && title.textContent !== t(area.labelKey)) title.textContent = t(area.labelKey);
  const seal = healthState._detailHead.querySelector<HTMLElement>('[data-health-detail-seal]');
  if (seal && seal.dataset.icon !== area.icon) {
    seal.dataset.icon = area.icon;
    draw(seal, html`<i data-lucide="${area.icon}"></i>`);
  }
}

/* DER NEUE BEREICH BLENDET EIN - IN DER SPALTE (R14 P11, R16 Bewegung).
 * Am Desktop schnitt die Detailspalte hart; jetzt ueber den geteilten Helfer
 * (utils/content-swap.ts). Nur Deckkraft: die Bereiche stehen untereinander in
 * einer Liste, eine Seitwaertsrichtung gibt es nicht. Schmal wechselt die Ebene
 * (activateArea).
 *
 * Der Tausch selbst ist das Umschalten von `hidden` davor; hier laeuft nur
 * die Bewegung, und ein zweiter Wechsel bricht sie ab. */
function markAreaEntering(route: string) {
  const panel = [...healthState._container!.querySelectorAll<HTMLElement>('[data-health-panel]')].find((p) => p.dataset.healthPanel === route);
  if (panel) swapContent(panel, null);
}

/**
 * Einen Bereich zeigen: Panel sichtbar, Inhalt einhängen, FAB, Kopf, Merker.
 * Die EINE Stelle, die das tut - für Klick, Adresse, Zurück/Vor und
 * Darstellungswechsel.
 */
export function activateArea(id: string) {
  const container = healthState._container;
  if (!container?.isConnected) return;
  healthState._wantedArea = id;
  const previous = healthState._activeArea;
  if (!previous || previous === id || isSplitNow()) {
    showArea(id);
    return;
  }
  // SCHMAL IST DER BEREICH EINE EBENE TIEFER (R18): er ersetzt die Uebersicht,
  // und Zurueck fuehrt zu ihr - derselbe Drill-down-Wechsel wie in den
  // Einstellungen (swapRegion): hinein von der Seite, zu der man geht, zurueck
  // andersherum, in RTL gespiegelt, unter reduzierter Bewegung nur die Blende.
  //
  // DER TAUSCH LAEUFT EINEN FRAME SPAETER. Er zeigt deshalb den dann zuletzt
  // verlangten Bereich: ein zweiter Tipp davor gewinnt.
  const direction = id === HEALTH_OVERVIEW_ID ? -1 : previous === HEALTH_OVERVIEW_ID ? 1 : 0;
  swapRegion(container.querySelector('.health-browse'), () => {
    const wanted = healthState._wantedArea!;
    if (wanted !== healthState._activeArea) showArea(wanted);
  }, { direction, fade: container.querySelector('.health-toolbar') })
    .catch((err) => console.error('[Health] area switch failed:', err));
}

function showArea(id: string) {
  if (!healthState._container?.isConnected) return;
  const route = healthAreaRoute(id);
  const previous = healthState._activeArea;
  const scroller = healthState._container.querySelector('.health-browse');
  const narrow = !isSplitNow();
  if (narrow && scroller && previous === HEALTH_OVERVIEW_ID && id !== HEALTH_OVERVIEW_ID) healthState._overviewScroll = scroller.scrollTop;
  healthState._activeArea = id;
  for (const panel of healthState._container.querySelectorAll<HTMLElement>('[data-health-panel]')) {
    panel.hidden = panel.dataset.healthPanel !== route;
  }
  placePanels();
  if (!narrow && previous && previous !== id) markAreaEntering(route);
  rememberHealthRoute(route);
  syncHealthHeader();
  updateHealthFab(route);
  maybeMountOverview(route);
  maybeMountVitals(route);
  maybeMountCycle(route);
  // Fasten ist ein eigenes Seitenmodul und baut sich bei jedem Einhängen neu -
  // dieselbe Auswahl ein zweites Mal ist kein Wechsel.
  if (previous !== id) maybeMountFasting(route);
  maybeMountMeds(route);
  maybeMountPrevention(route);
  maybeMountLabs(route);
  maybeMountActivity(route);
  maybeMountNutrition(route);
  // Die Zeilen laden, sobald die Liste zu sehen ist. Danach zieht nur der
  // verlassene Bereich nach - er hat womöglich gerade etwas gespeichert.
  if (!healthState._statusesRequested && (!narrow || id === HEALTH_OVERVIEW_ID)) refreshAllAreaStatuses();
  else if (healthState._statusesRequested && previous && previous !== id) refreshAreaStatus(previous);
  if (id === HEALTH_OVERVIEW_ID) healthState._pushedFromOverview = false;
  syncDetailHead();
  syncHoists();
  // Erst nach den Umzuegen: was danach ueber der Liste einzieht („Heute
  // faellig"), rechnet der Browser auf den Scrollstand drauf (Scroll-Anker).
  if (narrow && scroller && previous !== id) {
    scroller.scrollTop = id === HEALTH_OVERVIEW_ID ? healthState._overviewScroll : 0;
  }
}

export function wireAreasNav(signal: AbortSignal | undefined) {
  const nav = healthState._container!.querySelector<HTMLElement>('.health-areas')!;
  nav.addEventListener('click', (event: MouseEvent) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('[data-md-id]');
    if (!row) return;
    // DER BROWSER BEHÄLT SEINEN KLICK (dashboard.js): Cmd-, Strg-, Umschalt-
    // und Mittelklick öffnen den Bereich in einem neuen Tab oder Fenster.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    healthState.md!.open(row.dataset.mdId, row);
  }, { signal });
  // Esc hebt in einer Liste + Detail die Auswahl auf. Hier gibt es kein „nichts
  // gewählt": `/health` IST die Übersicht. Die Geste bleibt deshalb ohne
  // Wirkung, statt eine Adresse stehen zu lassen, die etwas anderes nennt als
  // das, was rechts steht.
  nav.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Escape' && (event.target as HTMLElement).closest?.('[data-md-id]')) event.stopPropagation();
  }, { capture: true, signal });

  healthState._container!.querySelector<HTMLElement>('.health-toolbar__back')?.addEventListener('click', (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    if (healthState._pushedFromOverview) history.back();
    else navigate('/health');
  }, { signal });
}
