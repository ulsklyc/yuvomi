/**
 * Draws the body of the current view (renderView) and the offline notice.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { dateTimeText } from '/utils/date-format.ts';
import { mountLoadError } from '/utils/empty-state.ts';
import { calState, state } from '../state.ts';
import type { CalendarView } from '../state.ts';
import { VIEWS } from '../constants.ts';
import { _dayIndex, buildDayIndex } from '../filters-model.ts';
import { loadRange } from '../data.ts';
import { afterNextPaint } from '/utils/row-fill.ts';
import { dropAgendaSelection, finishAgendaDetail, renderAgendaView } from './agenda.ts';
import { renderMonthView } from './month.ts';
import { renderWeekView } from './week.ts';
import { renderBlocksView } from './blocks.ts';
import { renderDayView } from './day.ts';
import { renderPeopleView } from './people.ts';
import { scheduleNeighborPrefetch } from './period-swipe.ts';
import { renderSidebar } from '../sidebar.ts';
import { closeCalendarSearch } from '../search.ts';

// --------------------------------------------------------
// Ansicht-Dispatcher
// --------------------------------------------------------

// Dezenter Offline-Hinweis oberhalb der Toolbar: zeigt den letzten Cache-Stand,
// wenn der Kalender offline aus dem Service-Worker-Cache bedient wurde.
function updateOfflineNotice() {
  const page = calState._container?.querySelector<HTMLElement>('#calendar-page');
  if (!page) return;
  const existing = page.querySelector<HTMLElement>('#cal-offline-notice');

  if (!state.offlineSince) {
    existing?.remove();
    return;
  }

  const stamp = dateTimeText(state.offlineSince);
  const label = t('offline.staleData', { time: stamp });

  if (existing) {
    const span = existing.querySelector<HTMLElement>('.cal-offline-notice__text');
    if (span) span.textContent = label;
    return;
  }

  const toolbar = page.querySelector<HTMLElement>('#cal-toolbar');
  const html = `
    <div class="cal-offline-notice" id="cal-offline-notice" role="status">
      <i data-lucide="cloud-off" class="icon-sm" aria-hidden="true"></i>
      <span class="cal-offline-notice__text">${esc(label)}</span>
    </div>`;
  if (toolbar) toolbar.insertAdjacentHTML('beforebegin', html);
  else page.insertAdjacentHTML('afterbegin', html);
  if (window.lucide) lucide.createIcons({ el: page.querySelector('#cal-offline-notice') });
}

/**
 * DER ANSICHTSWECHSEL IST RAEUMLICH (R19, Critique 2026-10-16). Bis dahin
 * blendete die neue Ansicht nur ein (Re-Critique 2026-09-28, A2 P3) - ohne
 * Fortfuehrung, Monat und Agenda kamen aus dem Nichts. Jetzt folgt die Bewegung
 * der Leiste: wer nach rechts waehlt (Monat -> Woche -> Tag -> Agenda), dem
 * schiebt sich die neue Ansicht von rechts herein, die alte tritt zurueck;
 * nach links umgekehrt (utils/content-swap.ts swapRegion, Regeln in
 * layout.css). Unter reduzierter Bewegung blenden die Bilder nur. Ohne View
 * Transition bleibt die 8px-Einblende in Schrittrichtung (swapContent).
 * @param {string} from  die Ansicht vor dem Wechsel
 * @param {string} to    die gewaehlte Ansicht
 * @returns {number} +1 nach rechts in der Leiste, -1 nach links, 0 gleich
 */
export function viewSwapDirection(from: CalendarView, to: CalendarView): number {
  return Math.sign(VIEWS.indexOf(to) - VIEWS.indexOf(from));
}

/**
 * A RUNNING SEARCH KEEPS THE BODY (#4038). A drawing can come late - a period that
 * loads slowly, a delete after its undo time - while one is typing; it must not take
 * the term or the results away, and closing the search draws the view anyway. What
 * one does to the calendar itself (a filter, a save) ends the search with `endSearch`:
 * the calendar never stands under a term it does not answer.
 *
 * `staged` (a change of view, #2358): the view is drawn now, the agenda's detail column
 * and the sidebar in the frames after it. A later drawing takes over what is left.
 */
export function renderView({ endSearch = false, staged = false }: { endSearch?: boolean; staged?: boolean } = {}) {
  const body = calState._container!.querySelector<HTMLElement>('#cal-body');
  if (!body) return;
  if (calState.searchActive) {
    if (!endSearch) return;
    closeCalendarSearch({ restoreView: false });
  }
  const drawing = ++lastDrawing;
  /* Das Lesemass der Seite folgt der ANSICHT, denn hier wechselt der Koerper
   * seine Natur: die Agenda ist eine Zeilenliste und will die Lesebahn, das
   * Monatsgitter ist eine Flaeche und will die ganze Content-Spalte. Ein
   * fester Modifier stimmte in genau einer der vier Ansichten - dieselbe
   * Kopplung wie auf /tasks (Liste gegen Kanban), und derselbe Guard prueft
   * sie (Critique 2026-08-13, zweite Runde).
   *
   * DER KOPF TOGGELT NICHT MEHR MIT (2026-08-27): er steht ueber vier
   * Koerpern, drei davon full-bleed, und seit die Ansichts-Umschalter in der
   * Bar-Zeile wohnen (Werkzeugzeilen-Regel) kann seine volle Titelzeile im
   * 720er-Deckel der Agenda nicht einzeilig wohnen (Sonde 19: zwei Zeilen
   * bei 1280px). EIN Kopf, EINE Breite - er haelt die Kante seines
   * breitesten Koerpers; die Agenda-LISTE behaelt ihre Lesebahn. Der
   * Kanten-Guard kennt diese Bauart (test-frontend-audit: Lesemass-Toggle
   * am Koerper ohne Kopf-Toggle). */
  const page = calState._container!.querySelector<HTMLElement>('#calendar-page');
  page?.classList.toggle('is-reading-measure', state.view === 'agenda');
  // DIE AGENDA IST LISTE + DETAIL (R10 L5, A2): am Desktop liess sie rechts
  // 436px leer. Der Container der Schwelle (`module-surface`) steht nur in der
  // Agenda an der Seitenwurzel; die drei Raster bleiben Flaeche.
  page?.classList.toggle('app-page--list-detail', state.view === 'agenda');
  // Die Tagesansicht fuehrt ab der Split-Schwelle eine Seitenspalte mit den
  // Folgetagen; dafuer ist die Seitenwurzel derselbe Container (layout.css).
  page?.classList.toggle('app-page--columns', state.view === 'day');
  if (state.view !== 'agenda') dropAgendaSelection();
  // Monats-Resize-Observer lösen, bevor das alte #month-grid detached wird;
  // nur die Monatsansicht setzt ihn danach wieder auf.
  calState._monthGridResizeObserver?.disconnect();
  calState._monthGridResizeObserver = null;
  calState._blocksResizeObserver?.disconnect();
  calState._blocksResizeObserver = null;
  body.replaceChildren();

  // Vor allen vier Ansichten: nach einem Ladefehler sind Termine, Aufgaben und
  // Feiertage ebenfalls leer. Das Gitter waere dann von einem leeren Monat
  // nicht zu unterscheiden, die Agenda zeigte ihren Leerzustand.
  if (state.loadError) {
    mountLoadError(body, {
      title: t('calendar.loadError'),
      description: t('common.loadErrorDescription'),
      error: state.loadError,
      retryLabel: t('common.retry'),
      onRetry: async () => { await loadRange(state.rangeFrom, state.rangeTo); renderView(); },
    });
    updateOfflineNotice();
    renderSidebar();
    return;
  }

  // Tages-Buckets einmal pro Render-Pass aufbauen; danach wieder deaktivieren,
  // damit spätere State-Mutationen (Modals etc.) keinen veralteten Index lesen.
  buildDayIndex();
  try {
    if (state.view === 'month')  renderMonthView(body);
    if (state.view === 'week')   renderWeekView(body);
    if (state.view === 'blocks') renderBlocksView(body);
    if (state.view === 'people') renderPeopleView(body);
    if (state.view === 'day')    renderDayView(body);
    if (state.view === 'agenda') renderAgendaView(body, { staged });
  } finally {
    _dayIndex.active = false;
    calState._renderedView = state.view;
  }
  if (window.lucide) lucide.createIcons({ el: body });
  updateOfflineNotice();
  scheduleNeighborPrefetch();
  syncHeadToScrollport(body);
  if (staged) drawBeside(body, drawing);
  else renderSidebar();
}

/** Counts the drawings: what a staged one has left ends with the next, or with the choice of another view. */
let lastDrawing = 0;

async function drawBeside(body: HTMLElement, drawing: number) {
  // The router moves the address before it takes the page away: a selection made in
  // that gap would write itself into the address of the next page.
  const { pathname } = location;
  for (const part of [finishAgendaDetail, renderSidebar]) {
    await afterNextPaint();
    if (drawing !== lastDrawing || state.view !== calState._renderedView || !body.isConnected || location.pathname !== pathname) return;
    part();
  }
}

/**
 * DER KOPF FOLGT DEM NEUEN SCROLLPORT, NICHT DEM ALTEN.
 *
 * Ob die Titelzeile eingeklappt ist, entscheidet der Kopf-Helfer der Shell
 * (utils/collapsing-header.ts) an Scroll-Ereignissen. Ein Ansichtswechsel ersetzt den
 * Scrollport aber, ohne dass einer scrollt: aus der eingeklappten Woche kam
 * man in einen Monat, der oben steht und gar nicht scrollen kann - und der
 * Kopf blieb eingeklappt, bis zum naechsten Ansichtswechsel. Ein
 * synthetisches `scroll` am neuen Port laesst die Shell mit IHRER Regel
 * (Schwelle, Hysterese, Reserve) neu urteilen; eine zweite Regel hier waere
 * die naechste, die auseinanderlaeuft.
 *
 * Ohne Nutzergeste urteilt die Shell dabei NUR ueber die Reserve (Re-Kritik
 * 2026-09-25): traegt der neue Port den eingeklappten Kopf nicht, klappt er
 * auf; einklappen tut ihn nur ein Scroll, den der Nutzer fuehrt. Sonst
 * klappte dieses Ereignis - der Port steht nach `scrollToHour` schon auf
 * „jetzt" - den Titel beim Tipp auf „Woche" ein und die Tabs sprangen.
 */
function syncHeadToScrollport(body: HTMLElement) {
  const port = body.querySelector<HTMLElement>('.page-scrollport');
  if (!port || typeof Event !== 'function' || typeof requestAnimationFrame !== 'function') return;
  // Einen Frame spaeter: der Kopf wird im selben Durchlauf neu gebaut
  // (renderToolbar), und die Shell misst ihn per MutationObserver erst
  // danach. Ein Urteil vor der Messung haette keine Lead-Zone.
  requestAnimationFrame(() => {
    if (port.isConnected) port.dispatchEvent(new Event('scroll'));
  });
}
