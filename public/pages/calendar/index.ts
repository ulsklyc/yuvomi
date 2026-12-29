/**
 * Modul: Kalender (Calendar)
 * Zweck: Monats-/Wochen-/Tages-/Agenda-Ansicht mit vollem Termin-CRUD
 * Abhängigkeiten: /api.js, /shell/navigation.ts + /shell/modules.ts, /utils/toast-show.ts
 *
 * The entry of the calendar page (phase 4, C5). The parts next to this file form layers,
 * listed from the bottom up; a part imports only parts listed before it:
 *
 *   state.ts
 *   constants.ts
 *   colors.ts
 *   icon-picker.ts
 *   dates.ts
 *   filters-model.ts
 *   time-text.ts
 *   bands.ts
 *   overlays.ts
 *   day-items.ts
 *   data.ts
 *   reminders.ts
 *   sync-targets.ts
 *   local-calendars.ts
 *   filters-sheet.ts
 *   series-scope.ts
 *   event-save.ts
 *   event-delete.ts
 *   event-duplicate.ts
 *   event-form.ts
 *   detail.ts
 *   period-title.ts
 *   views/month-keys.ts
 *   views/agenda.ts
 *   search.ts
 *   navigation.ts
 *   views/time-grid.ts
 *   views/month-fit.ts
 *   views/month-list.ts
 *   views/month.ts
 *   views/week.ts
 *   views/day.ts
 *   views/blocks.ts
 *   views/people.ts
 *   views/period-swipe.ts
 *   sidebar.ts
 *   views/dispatch.ts
 *   toolbar.ts
 *   page-listeners.ts
 *   test-hooks.ts
 *
 * A lower part that has to draw the view or the toolbar again calls it through `calHooks`
 * (state.ts); this file installs both functions when it loads.
 */

import { api } from '/api.js';
import { releaseAddressOnClose } from '/utils/master-detail.ts';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { wirePeriodSwipe } from '/utils/period-swipe.ts';
import { localizeBirthdayEvent } from '/utils/birthday-event.ts';
import { renderSkeletonList } from '/utils/skeleton.ts';
import { findPageFab } from '/utils/fab.ts';
import { todayKey } from '/shared/timezone.ts';
import { startLiveRefresh } from '/utils/live-refresh.ts';
import { keepPlace } from '/utils/keep-place.ts';
import { calHooks, calState, state } from './state.ts';
import type { CalendarEvent, CalendarViewer } from './state.ts';
import { MONTH_TITLES_KEY, PERIOD_SWIPE_VIEWS, SCHEDULE_DISPLAY_KEY, readOnly } from './constants.ts';
import { dayDeepLinkDate, deepLinkTargetDate, defaultCalendarView, findDeepLinkedOccurrence, getRangeForView, newEventDate, openDeepLink, validDateParam } from './dates.ts';
import { restoreWasteTypeFilter } from './overlays.ts';
import { applyEventFormPreferences, loadLocalCalendars, loadRange, loadUsers, reloadForView, reloadRangeQuietly } from './data.ts';
import { restoreAssignedToMe, restoreHiddenSources, restoreLayers, restorePeopleFilter } from './filters-sheet.ts';
import { openEventModal } from './event-form.ts';
import { openEventDetail } from './detail.ts';
import { CAL_SWIPE_AXIS, _neighborData, alignPeriodGhost, periodGhost, periodSpan, stepFromSwipe } from './views/period-swipe.ts';
import { renderSidebar, sidebarWanted, wireSidebar } from './sidebar.ts';
import { renderView } from './views/dispatch.ts';
import { renderToolbar, syncFilterCount } from './toolbar.ts';
import { bindPageListeners } from './page-listeners.ts';

// The hooks of state.ts (calHooks): lower parts draw the view, the toolbar and the sidebar through them.
calHooks.renderView = renderView;
calHooks.renderToolbar = renderToolbar;
calHooks.renderSidebar = renderSidebar;
calHooks.syncFilterCount = syncFilterCount;

// --------------------------------------------------------
// Entry Point
// --------------------------------------------------------

/** The range on screen again because another device changed it (#2994). False: ask again. */
async function refreshVisibleRange(container: HTMLElement, interrupted: () => boolean): Promise<boolean> {
  const { from, to } = getRangeForView(state.view, state.cursor!);
  // A step to another range is still loading: that load is newer.
  if (from !== state.rangeFrom || to !== state.rangeTo) return false;
  if (!await reloadRangeQuietly(from, to, interrupted)) return false;
  _neighborData.clear();
  await keepPlace(container, renderView);
  return true;
}

export async function render(container: HTMLElement, { user, signal }: { user?: CalendarViewer | null; signal?: AbortSignal } = {}): Promise<void> {
  calState._container = container;
  calState._renderedView = null;
  // A search ends with the visit: left running, it would keep the new page from drawing (#4038).
  calState.searchActive  = false;
  calState.searchQuery   = '';
  calState.searchResults = [];
  bindPageListeners();
  // Die Uhr des Haushalts: state.today markiert die Heute-Zelle, die Jetzt-Linie
  // und den Vorschlag fuer einen neuen Termin - alle drei muessen denselben Tag
  // meinen wie die Termine daneben (#829 Teil 3).
  state.today  = todayKey();
  state.cursor = state.today;
  state.view   = defaultCalendarView();
  calState._monthCollapsed = false;

  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', `
    <div class="calendar-page app-page app-page--full${sidebarWanted() ? ' has-cal-sidebar' : ''}" id="calendar-page" data-composition="full">
      ${/* DER KOPF STEHT SCHON VOR DEN DATEN, samt Aktions-Slot: die Shell
            dockt den FAB direkt nach dem synchronen Teil an (adoptPageFab in
            shell/router/fab-dock.ts) und findet ihn danach nur noch in der Shell-Ebene, nicht
            mehr in der Seite. Ohne Slot in diesem Moment blieb er am Desktop
            schwebend (gemessen 2026-09-27: x=1360, unten rechts). Den vollen
            Kopf baut renderToolbar() nach dem Laden und haengt den
            angedockten FAB dabei um. */ ''}
      ${/* `page-toolbar--period-title`: die benannte Variante „Zeitraum-Kopf"
            (DESIGN.md, Kopfregel mobil) - der Titel ist ein navigierbarer
            Zeitraum, und nur ein so markierter Kopf darf seine Werkzeuge mobil
            in Zeile 1 neben den Titel stellen (calendar.css, test:mobile-chrome).
            `page-toolbar--period-as-title`: die Shell-Variante „Zeitraum als
            Titel" (#1797, DESIGN.md Modulkopf) - ab 1024px ist der Zeitraum
            der sichtbare Titel, das <h1> nennt das Modul nur noch der
            Hilfstechnik (layout.css). */ ''}
      <div class="page-toolbar page-toolbar--wrap page-toolbar--period page-toolbar--period-title page-toolbar--period-as-title cal-toolbar" id="cal-toolbar">
        <h1 class="page-toolbar__title">${t('calendar.title')}</h1>
        <div class="page-toolbar__actions"></div>
      </div>
      <!-- Ansage der Tagesliste im Telefon-Monat (announceMonthDay). Ausserhalb
           von #cal-body, damit sie einen Neuaufbau der Ansicht ueberlebt: eine
           Live-Region, die mit ihrem Inhalt zusammen entsteht, sagt nichts an. -->
      <span id="cal-live" class="sr-only" role="status" aria-live="polite" aria-atomic="true"></span>
      <div class="cal-frame">
        ${/* DIE SPALTE STEHT VOM ERSTEN BILD AN (R20, E1-Befund Kalender 1920:
              CLS 0,136). Die Leiste kam erst mit renderSidebar() nach der
              ersten Ansicht dazu, und #cal-body rutschte von x 220 auf 536.
              Jetzt traegt die Seite `has-cal-sidebar` schon im Markup und die
              leere Leiste reserviert ihre Breite (calendar.css, Container-
              Regel); renderSidebar() fuellt sie nur noch. */ ''}
        <aside class="cal-sidebar" id="cal-sidebar" aria-label="${esc(t('calendar.sidebarLabel'))}"${sidebarWanted() ? '' : ' hidden'}></aside>
        <div id="cal-body" style="flex:1;display:flex;flex-direction:column;overflow:hidden;"></div>
      </div>
      ${/* Die CSS-Regel html[data-module-readonly] .page-fab (layout.css) blendet
            ihn ohnehin aus; hier faellt er ganz weg, damit `findPageFab` unten
            nicht doch noch einen Anlegeweg verdrahtet. */ ''}
      ${readOnly() ? '' : `
      <button class="page-fab" id="fab-new-event" aria-label="${t('calendar.newEvent')}" data-dock-label="${t('newLabel.calendar')}">
        <i data-lucide="plus" class="icon-xl" aria-hidden="true"></i>
      </button>`}
    </div>
  `);

  // DER VOLLE KOPF STEHT VOR DEN DATEN (Critique R21, a1/a6: CLS 0,057 mobil,
  // 0,026 laptop). Bis hierher trug der erste Frame nur Titel und Aktions-Slot,
  // und die Zeitraum-Zeile kam mit renderToolbar() nach dem Laden dazu - die
  // ganze Flaeche darunter (`.cal-frame`) rutschte 52px tiefer. Zeitraum,
  // Ansicht und Werkzeuge haengen an Cursor und Ansicht, nicht an den Daten;
  // die Ueberlappungswarnung ist eine Meldung UEBER die Daten und kommt mit
  // ihnen. Bis die Daten da sind, ist der Kopf `inert`: ein Schritt oder
  // Ansichtswechsel vor dem ersten Laden liefe gegen einen Wochenstart, den
  // erst die Praeferenzen kennen. Nach dem Laden baut renderToolbar() ihn mit
  // Filterzahl und Warnung neu - derselbe Knoten, nur sein Inhalt.
  state.scheduleWarnings = [];
  // WER SCHAUT, STEHT VOR DEM ERSTEN KOPF FEST: der Kopf steht seit R21 vor
  // den Daten (renderToolbar unten), und sein Filterzaehler liest
  // "Mir zugewiesen". Der Rest des Zustands folgt nach dem Laden.
  state.currentUserId = user?.id ?? null;
  state.user          = user ?? null;
  state.assignedToMe  = restoreAssignedToMe(state.user);
  // What another device changes (#2994), tasks included: the calendar draws
  // them. Started before the first load; busy until the page stands.
  let ready = false;
  if (signal) {
    startLiveRefresh({
      areas: ['calendar', 'tasks'],
      signal,
      isBusy: () => !ready || calState.searchActive,
      refresh: (interrupted) => refreshVisibleRange(container, interrupted),
    });
  }
  const toolbarEl = container.querySelector<HTMLElement>('#cal-toolbar')!;
  renderToolbar();
  toolbarEl.inert = true;

  // Lade-Skeleton sofort einblenden, damit der erste Frame nicht leer bleibt,
  // während Termine/Präferenzen laden (Sichtbarkeit des Systemstatus). Wird von
  // renderView() beim ersten Render ersetzt; aria-busy quittiert den Ladezustand.
  const bodyEl = container.querySelector<HTMLElement>('#cal-body')!;
  bodyEl.setAttribute('aria-busy', 'true');
  bodyEl.insertAdjacentHTML('beforeend', renderSkeletonList({ rows: 6, lines: 2 }));

  const params    = new URLSearchParams(window.location.search);
  const openLink  = openDeepLink(params);
  const openId    = openLink?.id ?? null;
  const dateParam = openLink ? openLink.date : validDateParam(params.get('date'));
  let initialEvent: CalendarEvent | null = null;
  const dayLink = dayDeepLinkDate(params);
  if (dayLink) {
    state.cursor = dayLink;
    state.view = 'day';
  }
  if (openId) {
    try {
      const eventRes = await api.get(`/calendar/${openId}`);
      if (eventRes?.data) {
        initialEvent = localizeBirthdayEvent(eventRes.data) as CalendarEvent;
        state.cursor = deepLinkTargetDate(initialEvent, dateParam);
      } else {
        console.warn('[Calendar] Deep-link event not found:', openId);
      }
    } catch (err) {
      console.warn('[Calendar] Deep-link event load failed:', err);
    }
  }

  const { from, to } = getRangeForView(state.view, state.cursor);
  const [,,, prefsRes, documentOptionsRes] = await Promise.all([
    loadRange(from, to),
    loadUsers(),
    loadLocalCalendars(),
    api.get('/preferences').catch(() => ({ data: {} })),
    api.get('/documents/meta/options').catch(() => ({ data: {} })),
  ]);
  applyEventFormPreferences(prefsRes.data, documentOptionsRes.data);
  // Der Zeitraum oben rechnet mit dem Wochenstart, den erst die Praeferenzen
  // kennen. Weicht er ab, wird nachgeladen, bevor etwas gezeichnet ist (#3870).
  await reloadForView();
  toolbarEl.inert = false;
  restoreLayers();
  state.wasteVisibleTypeIds = restoreWasteTypeFilter(user?.id);
  // Gegen 'compact' geprueft (R23 D14): wer nie umgeschaltet hat, sieht Bloecke;
  // wer die Chips bewusst gewaehlt hat, behaelt sie.
  state.scheduleDisplay = localStorage.getItem(SCHEDULE_DISPLAY_KEY) === 'compact' ? 'compact' : 'blocks';
  // Gegen 'true' geprueft, nicht gegen 'false' wie die Ebenen darueber: die
  // Ebenen sind AN, solange nichts anderes dasteht, dieser Schalter ist AUS.
  state.monthTitles = localStorage.getItem(MONTH_TITLES_KEY) === 'true';
  state.currentUserId = user?.id ?? null;
  state.user          = user ?? null;
  state.assignedToMe  = restoreAssignedToMe(state.user);
  state.people = restorePeopleFilter(state.users, state.user?.id);
  state.hiddenSources = restoreHiddenSources(state.user?.id);

  calState._miniMonth = null;
  calState._upNext = { events: null, loading: null, day: null, error: null };
  _neighborData.clear();
  wireSidebar(signal);
  renderToolbar();
  renderView();
  bodyEl.removeAttribute('aria-busy');
  ready = true;

  findPageFab('fab-new-event')?.addEventListener('click', () => openEventModal({ mode: 'create', date: newEventDate() }));

  // Wischen zwischen Zeitraeumen (utils/period-swipe.ts). Monat, Woche und Tag
  // sind Zeitraeume mit Nachbarn; die Agenda ist eine fortlaufende Liste, die
  // senkrecht gelesen wird, und die Suche hat gar keinen Zeitraum. Die
  // Pfeilknoepfe bleiben der Weg fuer Tastatur und Maus.
  // Seit R21 (D2) blaettert der Wisch ECHT um: der Nachbarzeitraum steht
  // vorgeladen als Panel bereit (periodGhost) und zieht mit, Stundenachse und
  // Wochentagskopf stehen (CAL_SWIPE_AXIS).
  wirePeriodSwipe(bodyEl, {
    enabled: () => !calState.searchActive && PERIOD_SWIPE_VIEWS.has(state.view),
    // Der Wisch gleitet selbst herein (period-swipe.js) - kein zweiter Uebergang.
    onStep: (step) => stepFromSwipe(bodyEl, step),
    neighbor: periodGhost,
    axis: CAL_SWIPE_AXIS,
    ghostMounted: alignPeriodGhost,
    span: periodSpan,
  });

  if (initialEvent) {
    const targetDate = deepLinkTargetDate(initialEvent, dateParam);
    const occurrence = findDeepLinkedOccurrence(state.events, initialEvent, targetDate);

    const chip =
      container.querySelector<HTMLElement>(`[data-date="${CSS.escape(targetDate)}"] [data-id="${CSS.escape(openId!)}"]`)
      // Die Agenda-Zeile traegt Termin und Tag an EINEM Knoten; ohne diese
      // Form fand der Rueckfall die erste Zeile einer Serie, nicht den Tag.
      ?? container.querySelector<HTMLElement>(`[data-id="${CSS.escape(openId!)}"][data-date="${CSS.escape(targetDate)}"]`)
      ?? container.querySelector<HTMLElement>(`[data-id="${CSS.escape(openId!)}"]`);

    // A day block folds entries behind "+N": a hidden chip anchors nothing.
    if (chip && !chip.hidden) {
      chip.scrollIntoView({ block: 'center', behavior: 'instant' });
      // In der Agenda mit Detailspalte: der Link WAEHLT den Termin aus, statt
      // ein Popover neben die Spalte zu setzen - und die Adresse nimmt die
      // Form der Auswahl an (`<id>.<Tag>`), ohne neuen History-Eintrag.
      // Nannte die Adresse die Auswahl schon (`<id>.<Tag>`), hat der Baustein
      // sie beim Aufbau eingeloest; die steht, auch wenn der Rueckfall unten
      // eine andere Zeile derselben Serie gefunden hat.
      if (calState._agendaMd?.isSplit() && chip.dataset.mdId) {
        if (calState._agendaMd.selectedId() == null) calState._agendaMd.select(chip.dataset.mdId, { history: 'replace' });
      }
      else openEventDetail(occurrence!, chip);
    } else {
      // Kein sichtbarer Chip (Termin außerhalb der aktuellen Ansicht): Der
      // Deep-Link landet trotzdem in der Leseansicht, nur ohne Verankerung.
      openEventDetail(occurrence!);
    }
    // Die Leseansicht schliesst - `?open=` geht mit ihr (R22, D2); in der
    // Agenda-Spalte ist die Adresse die Auswahl und bleibt.
    releaseAddressOnClose('open', params.get('open')!, { signal });
  }
}

export { openEventById, openNewEvent } from './detail.ts';
export { __test } from './test-hooks.ts';
