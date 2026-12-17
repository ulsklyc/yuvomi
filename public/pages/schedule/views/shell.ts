/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { esc } from '/utils/html.js';
import { swapPeriod, wirePeriodArrowKeys } from '/utils/period-stepper.js';
import { swapContent } from '/utils/content-swap.js';
import { setPageFabAction } from '/utils/fab.js';
import { installPopoverMenus } from '/utils/popover-menu.js';
import { wireTablist } from '/utils/tablist.js';
import { attachSegmentIndicator } from '/utils/segment-indicator.js';
import { scheduleRouteForView } from '/utils/schedule-tabs.js';
import { scheduleMod, scheduleHooks } from '../state.ts';
import { userName, readOnly } from '../access.ts';
import { refreshOverview, refreshStatistics } from '../data.ts';
import { planningNeedsShiftTypes } from './planning.ts';
import { setStatisticsRange, applyStatistics } from './statistics.ts';
import { openScheduleCreateModal } from '../dialogs/create.ts';
import { submitForm } from '../forms.ts';
import { navigate } from '/shell/navigation.ts';

/**
 * `step` setzt nur das Blaettern in der Uebersicht: dann bleibt der gezeigte
 * Zeitraum stehen, bis die Antwort da ist, und der neue kommt gerichtet herein
 * (swapPeriod) - vorher leerte jeder Schritt die Flaeche in eine Ladekarte.
 */
export async function activateView(view: string, { step = null }: { step?: number | null } = {}): Promise<void> {
  const direction = scheduleMod.pendingTabDirection;
  scheduleMod.pendingTabDirection = null;
  scheduleMod.activeView = view;
  const bodyEl = () => scheduleMod.root?.querySelector('.schedule-body') ?? null;
  // Erster Aufbau dieser Aktivierung: beim Reiterwechsel als Blende in
  // Schrittrichtung der Leiste, sonst ein schlichtes Neuzeichnen.
  const paint = () => {
    if (direction === null) scheduleHooks.renderPage!();
    else swapContent(bodyEl(), scheduleHooks.renderPage, { direction });
  };
  if (view === 'overview') {
    if (step === null) scheduleMod.overviewAlignPending = true;
    const requestId = ++scheduleMod.overviewRequestId;
    const hold = step !== null && !scheduleMod.overview.loading && !scheduleMod.overview.error;
    if (hold) {
      scheduleMod.overview = { ...scheduleMod.overview, error: false };
    } else {
      scheduleMod.overview = { ...scheduleMod.overview, entries: [], holidays: [], loading: true, error: false };
      paint();
    }
    try { await refreshOverview(); }
    catch (error) {
      if (requestId !== scheduleMod.overviewRequestId) return; // eine juengere Anfrage entscheidet, nicht diese veraltete
      // Das Fehlerobjekt selbst, und KEIN Toast (Critique R19): der
      // Fehlerzustand der Flaeche nennt die Ursache aus dem Fehler und bleibt
      // stehen - ein Toast daneben sagte dasselbe ein zweites Mal.
      scheduleMod.overview = { ...scheduleMod.overview, loading: false, error };
    }
    if (requestId === scheduleMod.overviewRequestId) {
      if (hold) swapPeriod(bodyEl(), step as number, scheduleHooks.renderPage);
      else scheduleHooks.renderPage!();
    }
    return;
  }
  if (view !== 'statistics') { paint(); return; }
  const requestId = ++scheduleMod.statisticsRequestId;
  scheduleMod.statistics = { ...scheduleMod.statistics, entries: [], bounds: null, loading: true, error: false };
  paint();
  try { await refreshStatistics(); }
  catch (error) {
    if (requestId !== scheduleMod.statisticsRequestId) return;
    scheduleMod.statistics = { ...scheduleMod.statistics, loading: false, error };
  }
  if (requestId === scheduleMod.statisticsRequestId) scheduleHooks.renderPage!();
}

function renderScheduleWarnings() {
  if (!scheduleMod.state.warnings.length) return '';
  return '<div class="schedule-warnings" role="status">' + scheduleMod.state.warnings.map((warning) => '<p>' + esc(t('schedule.overlapWarning', { date: dateText(warning.date_key), user: userName(warning.user_id) })) + '</p>').join('') + '</div>';
}

// Ein Reiterwechsel ist eine Navigation: Adresse UND Verlaufseintrag. Bis R17
// fragte er vorher nach ungespeicherten Zyklustagen einer offenen Karte
// (S-03); seit das Bearbeiten im Dialog laeuft, haelt dessen eigener
// Verwerfen-Schutz die Eingabe, und hinter einem Dialog wechselt niemand den Reiter.
export function navigateToView(id: string): void {

  // S-10: navigate() statt eines blossen activateView() - haengt Adresse UND
  // Verlaufseintrag an. Da /schedule/<tab> bereits als eigene Route
  // registriert ist (router.js) und dieses Modul schon gerendert ist, nimmt
  // der Router den Soft-Nav-Pfad (update() unten fuehrt dieselbe
  // activateView() dann aus) statt eines vollen Neu-Renderns.
  navigate(scheduleRouteForView(id));
}

/**
 * Builds the toolbar and tab rail ONCE. `renderPage()` below only touches
 * `.schedule-body` on a tab switch, so a FAB the router docks into
 * `.page-toolbar__actions` survives every subsequent tab change instead of
 * being destroyed along with a full-page reset.
 */
/**
 * Kopf der Seite: Titel und Reiter. Zwischen 768 und 1023px stehen die Reiter
 * in der Titelzeile (`.page-toolbar--tabs-title`), darunter wieder unter dem
 * Titel - der Kopf nennt den Ort (R21, D7). Auch der Ladefehler in render()
 * baut diesen Kopf, statt die Seite ohne ihn zu zeigen.
 */
export function scheduleHeadHtml(current: string = scheduleMod.activeView): string {
  // DER PLAN ZUERST (Entscheidung R17, E1). Die Uebersicht - die Woche als Raster,
  // bis R21 "Vergleich" (Critique a3: anders benannt als der erste Reiter jedes
  // anderen Moduls) - ist das, wofuer jemand den Schichtplan oeffnet; bis R17 stand er als
  // letzter Reiter hinter drei Reitern Stammdaten und verlangte dort erst eine
  // Personenwahl. Die Adressen der Reiter bleiben (utils/schedule-tabs.js).
  const tabs = [
    ['overview', t('schedule.overview')],
    ['shifts', t('schedule.shiftTypes')],
    ['patterns', t('schedule.planning')],
    ['statistics', t('schedule.statistics')],
  ];
  // DER KOPF DER KALENDER-BAUART (R24 S7b, Entscheidung S7-F1): Zeitraum,
  // Woche/Tag und Personen der Uebersicht stehen im Center-Slot des Kopfs
  // (renderOverviewNav), in jeder Breite - wie im Kalender und im Budget,
  // nicht als klebende Inhaltszeile. Die Seite ist gedeckelt (schedule.css),
  // jeder Reiter scrollt in seinem eigenen Port, und der Kopf klappt beim
  // Scrollen per Klasse ein (`--period`, die Kopf-Mechanik der Shell in utils/ux.js).
  return `<header class="page-toolbar page-toolbar--wrap page-toolbar--period page-toolbar--period-inline schedule-toolbar">
      <h1 class="page-toolbar__title">${esc(t('schedule.title'))}</h1>
      <div class="page-toolbar__center schedule-nav"></div>
      <div class="page-toolbar__actions"></div>
      <div class="sub-tabs-bar schedule-tabs page-toolbar__bar" role="tablist" aria-label="${esc(t('schedule.title'))}">
        ${tabs.map(([id, label]) => `<button class="sub-tab${id === current ? ' sub-tab--active' : ''}" id="schedule-tab-${id}" type="button" role="tab" data-tab-id="${id}" aria-controls="schedule-body" aria-selected="${id === current ? 'true' : 'false'}" tabindex="${id === current ? '0' : '-1'}">${esc(label)}</button>`).join('')}
      </div>
    </header>`;
}

export function renderShell(): void {
  scheduleMod.root!.replaceChildren();
  scheduleMod.root!.insertAdjacentHTML('beforeend', `<div class="schedule-page app-page app-page--full" data-composition="full">
    ${scheduleHeadHtml()}
    <div class="schedule-today-slot"></div>
    <div class="schedule-body" id="schedule-body" role="tabpanel" tabindex="0"></div>
  </div>`);
  // Geteilte Tablist-Verhaltensschicht (Klick + Pfeiltasten/Home/End + Roving-
  // Tabindex + ARIA, utils/tablist.js) statt einer Handnachbildung ohne
  // Tastatursteuerung - dieselbe Grammatik wie Budget/Kalender/Rewards/
  // Haushaltshilfe fuer ihre jeweilige Haupt-Tab-Leiste. wireTablist() malt den
  // aktiven Tab selbst (Klasse/aria-selected/tabindex) und bringt die
  // Scroll-Fade-Affordanz gleich mit - eine zusaetzliche wireScrollFade()-Zeile
  // hier waere seither doppelt verdrahtet.
  // manualActivation (Review zu #1099): onChange() hier navigiert echt
  // (navigate()) und fetcht Statistik/Uebersicht neu -
  // ohne manualActivation loeste JEDER Pfeiltastendruck beim blossen
  // Durchblaettern der Tableiste jeweils einen davon aus. Mit
  // manualActivation bewegen Pfeiltasten/Home/End nur den Fokus; erst
  // Enter/Leertaste (oder ein Klick) aktiviert den Tab wirklich.
  scheduleMod.scheduleTablist = wireTablist(scheduleMod.root!.querySelector('.schedule-tabs'), {
    activeId: scheduleMod.activeView,
    manualActivation: true,
    onChange: (id, { direction = 0 } = {}) => { scheduleMod.pendingTabDirection = direction; navigateToView(id); },
  }) as typeof scheduleMod.scheduleTablist;
  // Gleitende Auswahl-Kapsel (utils/segment-indicator.js), dieselbe Bewegung
  // wie die Gesundheit auf derselben `.sub-tabs-bar` (Kanon, Runde 7 D8). Die
  // Leiste wird hier EINMAL gebaut; die Kapsel folgt sync()/Klick selbst.
  attachSegmentIndicator(scheduleMod.root!.querySelector<HTMLElement>('.schedule-tabs') as HTMLElement);
  // Links/Rechts blaettern am Stepper im Kopf (utils/period-stepper.js,
  // Critique R21) - einmal am Slot, der den Neuaufbau des Steppers ueberlebt.
  wirePeriodArrowKeys(scheduleMod.root!.querySelector('.schedule-nav'));
  scheduleMod.root!.addEventListener('submit', submitForm);
  // Die Mehr-Knoepfe der Listenzeilen (editDeleteMenu) - idempotent.
  installPopoverMenus(scheduleMod.root as HTMLElement);
  scheduleMod.root!.addEventListener('click', (event) => {
    const actionButton = (event.target as HTMLElement).closest<HTMLElement>('[data-action]');
    if (actionButton) scheduleHooks.action!({ currentTarget: actionButton });
  });
  scheduleMod.root!.addEventListener('change', async (event) => {
    if ((event.target as HTMLElement).matches('.schedule-stat-range__select')) {
      // Das schmale Gegenstueck zum Segment (R9 M11) - derselbe Wechsel.
      setStatisticsRange((event.target as HTMLSelectElement).value);
    } else if ((event.target as HTMLElement).closest('form[data-form="statistics"]')) {
      // Person, Monate oder Tage: sofort neu rechnen (applyStatistics).
      applyStatistics();
    }
  });
  // S-17: Tastaturaktivierung der als role="button" ausgezeichneten
  // Heute-Zeilen/Uebersicht-Bloecke (Enter/Space) - dasselbe Muster wie
  // calendar.js' Agenda-Ansicht fuer ihre eigenen role="button"-Zeilen.
  scheduleMod.root!.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    // Der Tageskopf der Woche ist ein Knopf in den Tag (wie im Kalender).
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-action="view-schedule-entry"], [data-action="overview-open-day"]');
    if (!target || target !== event.target) return;
    event.preventDefault();
    scheduleHooks.action!({ currentTarget: target });
  });
}

// DER SLOT UEBER DEN REITERN TRAEGT NUR NOCH DIE UEBERSCHNEIDUNGS-WARNUNG.
// Bis R24 stand hier die Zeile „Heute" mit einer Marke je Eintrag - seit
// 2026-09-12 ueber JEDEM Reiter, damit der erste Block beim Wechsel nicht
// springt. Die Critique (G1-Schichtplan-P2-2) fand sie am falschen Ort: auf
// Schichtarten, Planung und Auswertung klebte sie ohne Abstand unter der
// Reiterlinie, und auf der Uebersicht - wo „heute" hingehoert - lag sie ueber
// dem Bild, weil die Seite zur laufenden Stunde rollt. Heute steht jetzt im
// Raster der Uebersicht (Tageskopf im Akzentkreis, Jetzt-Linie, die Bloecke
// selbst; jeder oeffnet das Detail), die Konfigurations-Reiter sind ruhig. Der
// Slot bleibt ein Geschwister von `.schedule-body`, gefuellt unabhaengig vom
// Reiter: die Warnung gilt fuer alle.
export function renderTodayCard() {
  const slot = scheduleMod.root?.querySelector('.schedule-today-slot');
  if (!slot) return;
  slot.replaceChildren();
  slot.insertAdjacentHTML('beforeend', renderScheduleWarnings());
}
/**
 * Was der FAB auf einem Tab anlegt. Auf der Planung OHNE Schichtart
 * (planningNeedsShiftTypes(), Re-Critique 2026-09-28 A2 P2-6) nennt er das
 * Nomen, das fehlt - "Schichtart" - und oeffnet dessen Formular, statt in ein
 * Eintrag-Formular zu fuehren, das nichts zum Waehlen hat. Dieselbe Regel wie
 * die Entsorgung ohne Abfallart.
 */
export function scheduleFabIntent(view: string = scheduleMod.activeView): { view: string } {
  // DIE UEBERSICHT HAT EINEN ANLEGEWEG (R23 S10, Critique G1 P3): sie ist der
  // Startreiter, und wer dort eine Luecke sieht, legt den Plan von hier an -
  // derselbe Dialog wie in der Planung, kein Umweg ueber den Reiter.
  const planned = view === 'overview' ? 'patterns' : view;
  const target = planned === 'patterns' && planningNeedsShiftTypes() ? 'shifts' : planned;
  return { view: target };
}

export function updateScheduleFab(): void {
  if (!scheduleMod.scheduleFab) return;
  const intent = scheduleFabIntent(scheduleMod.activeView);
  // `aria-label` nennt die AKTION ("Schichtart erstellen", "Eintrag
  // hinzufuegen"), das angedockte Wort das NOMEN der Sache ("Schichtart",
  // "Eintrag") - wie jedes Modul (Komponenten-Kanon, Runde 7 D3; die
  // Verbphrase war mit 193px der breiteste Kopfknopf der App, Re-Critique
  // 2026-09-27 A8 P3-3). Nie der Tabname: ein eigenes Kurzwort ("Planning")
  // sah am Docking-Ort aus, als liesse sich der Tab selbst antippen (S-09).
  // R23 D14: „Eintrag" sagte nicht, was entsteht - die Planung legt
  // Schichtplaene an (Muster, Ausnahme, Zusatzschicht); das Nomen ist dasselbe
  // Wort, das die Ueberlappungswarnung schon benutzt.
  const labels: Record<string, string> = {
    shifts: t('schedule.createShiftType'),
    patterns: t('schedule.addPlan'),
  };
  const nouns: Record<string, string> = {
    shifts: t('newLabel.scheduleShiftType'),
    patterns: t('newLabel.schedulePlan'),
  };
  setPageFabAction(scheduleMod.scheduleFab, {
    label: labels[intent.view],
    // Auf den Lese-Tabs versteckt, aber mit Nomen: ohne `data-dock-label`
    // dockte der Knopf nach einem Einstieg ueber Statistik/Uebersicht nie an.
    dockLabel: nouns[intent.view] || scheduleMod.scheduleFab.dataset.dockLabel || nouns.shifts,
    // Die Auswertung ist eine reine Leseansicht - kein "Anlegen"; die
    // Uebersicht legt seit R23 einen Plan an (scheduleFabIntent). Ausgeblendet ist nicht dasselbe wie unerreichbar (siehe readOnly()/
    // action()) - der Handler bleibt trotzdem gesperrt.
    hidden: readOnly() || scheduleMod.activeView === 'statistics',
    onClick: () => openScheduleCreateModal(scheduleFabIntent(scheduleMod.activeView).view),
  });
}
