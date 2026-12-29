/**
 * The sidebar from about 1600px: mini month, filters, up next.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { api } from '/api.js';
import { t, getLocale, formatMonthYear } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { swapPeriod } from '/utils/period-stepper.ts';
import { weekdayOrder } from '/shared/date.ts';
import { localizeBirthdayEvent } from '/utils/birthday-event.ts';
import { dayHeading } from '/utils/day-label.ts';
import { emptyStateHTML } from '/utils/empty-state.ts';
import { loadErrorSentence } from '/utils/friendly-error.ts';
import { calHooks, calState, state } from './state.ts';
import type { CalendarEvent } from './state.ts';
import { eventSurfaceStyle } from './colors.ts';
import { addDays, addMonths, getRangeForView, localDate, localTime, monthGridSpan } from './dates.ts';
import { UP_NEXT_DAYS, eventEndDate, isVisibleLayer, passesPersonFilters, passesSourceFilter, sidebarShown } from './filters-model.ts';
import { eventTimeText } from './time-text.ts';
import { reloadForView } from './data.ts';
import { openLocalCalendarsModal } from './local-calendars.ts';
import { applyCalendarFilterInput, calendarFilterParts, toggleCalendarPersonChip } from './filters-sheet.ts';
import { openEventDetail } from './detail.ts';
import { updateLabel } from './period-title.ts';
import { closeCalendarSearch } from './search.ts';

// --------------------------------------------------------
// Seitenleiste ab ca. 1600px (Critique R19, Entscheidung Ulas 2026-10-16)
// --------------------------------------------------------
//
// Bei 1920 standen links und rechts der zentrierten Inhaltsspalte zusammen
// 420px leer, waehrend Mini-Monat, Kalenderliste und „Als Naechstes" - das,
// was Apple Kalender und Fantastical in ihrer Seitenleiste fuehren - nur im
// Filterblatt oder gar nicht zu haben waren. Ab einer Kalenderflaeche von
// 86.25rem (1600er-Fenster mit Seitenleiste: 1380px) steht deshalb links eine
// Spalte mit
//   1. dem Mini-Monat - ein Tipp auf einen Tag springt in der gewaehlten
//      Ansicht dorthin, die Pfeile blaettern nur die Uebersicht;
//   2. Personen und Kalendern als Schalter - DIESELBEN Bausteine und derselbe
//      Zustand wie im Filterblatt (calendarFilterParts, eine Quelle);
//   3. „Als Naechstes" - die naechsten Termine ab jetzt, gefiltert wie die
//      Ansicht.
// Darunter (und in Agenda und Suche, die selbst Listen sind) bleibt alles wie
// bisher: `display: none` ueber die Container-Abfrage in calendar.css, und
// gebaut wird die Spalte dann gar nicht.

/** Wie viele Termine „Als Naechstes" nennt. */
const UP_NEXT_COUNT = 5;

export function sidebarWanted() {
  return !calState.searchActive;
}

/**
 * „Als Naechstes" gehoert nicht in die Agenda (R20): die Liste daneben IST,
 * was als Naechstes ansteht. Mini-Monat und Filter bleiben - und mit ihnen
 * die Spalte: vorher fiel die Leiste in der Agenda ganz weg, und der Inhalt
 * sprang beim Ansichtswechsel von x 536 auf 220 (1920px, Re-Critique 2026-10-17).
 */
function upNextWanted() {
  return state.view !== 'agenda';
}

/**
 * DER MINI-MONAT GEHOERT NICHT NEBEN DEN MONAT (Critique R21, a3: bei 1920
 * doppelte die 300px-Spalte das Raster daneben - dieselben 42 Tage zweimal).
 * In Woche und Tag ist er die Uebersicht, aus der man springt; im Monat zeigt
 * die Ansicht selbst, was er zeigen wuerde. Die Spalte bleibt (Filter, "Als
 * Naechstes"), ihre Breite auch - nichts rueckt beim Ansichtswechsel.
 */
export function miniMonthWanted() {
  return state.view !== 'month';
}

export function miniMonthHtml() {
  const monthStart = calState._miniMonth ?? `${state.cursor!.slice(0, 7)}-01`;
  const { from } = monthGridSpan(monthStart);
  const range = getRangeForView(state.view, state.cursor!);
  const d = new Date(`${monthStart}T00:00:00`);
  const title = formatMonthYear(d.getFullYear(), d.getMonth() + 1);
  const narrow = new Intl.DateTimeFormat(getLocale(), { weekday: 'narrow', timeZone: 'UTC' });
  const longDay = new Intl.DateTimeFormat(getLocale(), { calendar: 'gregory', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const heads = weekdayOrder(state.weekStart).map((dow) => (
    `<span class="cal-mini__dow" aria-hidden="true">${esc(narrow.format(new Date(Date.UTC(2024, 0, 7 + dow))))}</span>`
  )).join('');
  const cells = Array.from({ length: 42 }, (_, i) => {
    const day = addDays(from, i);
    const [y, m, dd] = day.split('-').map(Number);
    const classes = ['cal-mini__day'];
    if (day.slice(0, 7) !== monthStart.slice(0, 7)) classes.push('cal-mini__day--other');
    // Das Band zeigt Woche oder Tag im Monat; im Monat selbst waere es nur
    // eine zweite Flaeche hinter jedem Tag.
    if (state.view !== 'month' && day >= range.from && day <= range.to) classes.push('is-in-view');
    if (day === state.cursor) classes.push('is-cursor');
    const today = day === state.today;
    return `<button type="button" class="${classes.join(' ')}" data-mini-date="${day}"${today ? ' aria-current="date"' : ''}
      aria-label="${esc(longDay.format(new Date(Date.UTC(y, m - 1, dd))))}">${dd}</button>`;
  }).join('');
  return `
    <section class="cal-mini" aria-labelledby="cal-mini-title">
      <div class="cal-mini__head">
        <h2 class="cal-mini__title" id="cal-mini-title">${esc(title)}</h2>
        <button type="button" class="btn btn--icon btn--ghost cal-mini__step" data-mini-step="-1" aria-label="${esc(t('calendar.prevMonth'))}">
          <i data-lucide="chevron-left" class="icon-md" aria-hidden="true"></i>
        </button>
        <button type="button" class="btn btn--icon btn--ghost cal-mini__step" data-mini-step="1" aria-label="${esc(t('calendar.nextMonth'))}">
          <i data-lucide="chevron-right" class="icon-md" aria-hidden="true"></i>
        </button>
      </div>
      <div class="cal-mini__grid">${heads}${cells}</div>
    </section>`;
}

export function sidebarFiltersHtml() {
  const { meRow, peopleChips, sourceRows, manageRow } = calendarFilterParts();
  const group = (title: string, html: string) => (html ? `
    <section class="cal-sidebar__group">
      <h2 class="cal-sidebar__title">${esc(title)}</h2>
      ${html}
    </section>` : '');
  return group(t('calendar.filtersSources'), sourceRows + manageRow)
    + group(t('calendar.filtersPeople'), meRow + peopleChips);
}

/**
 * Die naechsten Termine ab jetzt, gefiltert wie die Ansicht (Ebenen, Quellen,
 * Personen). Laufende Termine von heute zaehlen mit, Vergangenes nicht.
 */
export function upNextEvents(events: CalendarEvent[] | null | undefined, now: number = Date.now()) {
  const list = (events ?? []).filter((e) => (state.layerBirthdays || isVisibleLayer(e))
    && passesSourceFilter(e) && passesPersonFilters(e));
  const future = list.filter((e) => {
    if (e.all_day || !String(e.end_datetime ?? e.start_datetime).includes('T')) return eventEndDate(e) >= state.today;
    const end = Date.parse(e.end_datetime ?? e.start_datetime);
    return Number.isNaN(end) || end > now;
  });
  const sortKey = (e: CalendarEvent) => `${localDate(e.start_datetime)} ${e.all_day ? '00:00' : localTime(e.start_datetime)}`;
  return future.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0)).slice(0, UP_NEXT_COUNT);
}

export function upNextHtml() {
  const events = calState._upNext.events;
  const title = `<h2 class="cal-sidebar__title">${esc(t('calendar.upNextTitle'))}</h2>`;
  // Gescheitert ist nicht leer (Review #2049): ein ruhiger Satz zur Ursache und
  // der Weg zurueck. Kompakt und ohne role="alert" - die Leiste baut sich nach
  // jeder Ansicht neu, und der Kalender daneben steht ja.
  if (calState._upNext.error) {
    return `<section class="cal-sidebar__group cal-upnext">${title}${emptyStateHTML({
      compact: true,
      className: 'cal-upnext__error',
      description: loadErrorSentence(calState._upNext.error) ?? t('common.loadErrorDescription'),
      action: { label: t('common.retry'), tone: 'secondary', icon: 'refresh-cw', attrs: { 'data-upnext-retry': '' } },
    })}</section>`;
  }
  if (events == null) return `<section class="cal-sidebar__group cal-upnext" aria-busy="true">${title}</section>`;
  const rows = upNextEvents(events);
  if (!rows.length) {
    return `<section class="cal-sidebar__group cal-upnext">${title}<p class="cal-upnext__empty">${esc(t('calendar.upNextEmpty'))}</p></section>`;
  }
  const dayFmt = new Intl.DateTimeFormat(getLocale(), { calendar: 'gregory', weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  return `
    <section class="cal-sidebar__group cal-upnext">
      ${title}
      <ul class="cal-upnext__list">
        ${rows.map((ev) => {
    const day = localDate(ev.start_datetime) < state.today ? state.today : localDate(ev.start_datetime);
    const [y, m, dd] = day.split('-').map(Number);
    const dayText = dayHeading(day).relative || dayFmt.format(new Date(Date.UTC(y, m - 1, dd)));
    const when = ev.all_day ? t('calendar.allDay') : eventTimeText(ev, day);
    return `
        <li>
          <button type="button" class="cal-upnext__row" data-upnext-id="${esc(String(ev.id))}" data-date="${esc(day)}" style="${eventSurfaceStyle(ev)}">
            <span class="cal-upnext__dot" aria-hidden="true"></span>
            <span class="cal-upnext__text">
              <span class="cal-upnext__name">${esc(ev.title)}</span>
              <span class="cal-upnext__when">${esc(dayText)} · ${esc(when)}</span>
            </span>
          </button>
        </li>`;
  }).join('')}
      </ul>
    </section>`;
}

/**
 * Muss „Als Naechstes" (neu) laden? Ein neuer Tag oder ein frischer Stand der
 * Ansicht (`day = null`) immer; sonst nur, solange weder Termine noch ein
 * Fehler da sind. Ein Fehler laedt hier NICHT von selbst nach - die Leiste
 * zeichnet sich nach jeder Ansicht neu, das waere eine Schleife. Zurueck geht
 * es per „Erneut versuchen" oder mit dem naechsten geladenen Zeitraum.
 */
export function upNextNeedsLoad() {
  return calState._upNext.day !== state.today || (calState._upNext.events == null && !calState._upNext.error);
}

/** Ein eigener kurzer Abruf: die Ansicht kann einen ganz anderen Monat laden. */
export function loadUpNext({ force = false } = {}) {
  if (!force && (calState._upNext.loading || (calState._upNext.events && calState._upNext.day === state.today))) return calState._upNext.loading;
  const from = state.today;
  const to = addDays(state.today, UP_NEXT_DAYS);
  const run = api.get(`/calendar?from=${from}&to=${to}`)
    .then((res) => { calState._upNext = { events: (res.data ?? []).map(localizeBirthdayEvent), loading: null, day: from, error: null }; })
    // Kein leeres Ergebnis ablegen: das hiesse „nichts steht an", und der Tag
    // gaelte als geladen (Review #2049).
    .catch((err) => { console.warn('[Calendar] Als Naechstes:', err); calState._upNext = { events: null, loading: null, day: from, error: err }; })
    .then(() => renderSidebar());
  calState._upNext.loading = run;
  calState._upNext.error = null;
  return run;
}

/**
 * Zeichnet die Seitenleiste neu - nach jeder Ansicht (renderView), denn sie
 * zeigt Zeitraum und Filter mit. Ein Schalter oder Tag, der den Fokus hatte,
 * bekommt ihn nach dem Neuaufbau zurueck.
 */
export function renderSidebar() {
  const page = calState._container?.querySelector<HTMLElement>('#calendar-page');
  const aside = calState._container?.querySelector<HTMLElement>('#cal-sidebar');
  if (!page || !aside) return;
  const wanted = sidebarWanted();
  // The filter button counts what the sidebar does not show. The page keeps its
  // width when the sidebar steps aside, so the observer below does not see it (#4038).
  const moved = aside.hidden === wanted;
  page.classList.toggle('has-cal-sidebar', wanted);
  aside.hidden = !wanted;
  if (moved) calHooks.syncFilterCount!();
  if (!sidebarShown(aside)) { aside.replaceChildren(); return; }
  if (upNextWanted() && upNextNeedsLoad()) loadUpNext();

  const active = document.activeElement;
  let refocus: string | null = null;
  if (active && aside.contains(active)) {
    for (const attr of ['data-mini-date', 'data-mini-step', 'data-filter-source', 'data-filter-mine', 'data-value', 'data-upnext-id', 'data-upnext-retry', 'data-filter-manage-calendars']) {
      if (active.hasAttribute(attr)) { refocus = `[${attr}="${CSS.escape(active.getAttribute(attr)!)}"]`; break; }
    }
  }
  aside.replaceChildren();
  aside.insertAdjacentHTML('beforeend', (miniMonthWanted() ? miniMonthHtml() : '') + sidebarFiltersHtml() + (upNextWanted() ? upNextHtml() : ''));
  window.lucide?.createIcons({ el: aside });
  if (refocus) aside.querySelector<HTMLElement>(refocus)?.focus();
}

/** Spring in der gewaehlten Ansicht auf einen Tag (Mini-Monat). */
async function jumpToDate(date: string) {
  if (calState.searchActive) closeCalendarSearch({ restoreView: false });
  calState._monthFocusDate = null;
  const dir = date === state.cursor ? 0 : (date < state.cursor! ? -1 : 1);
  state.cursor = date;
  calState._miniMonth = null;
  await reloadForView();
  updateLabel();
  swapPeriod(calState._container?.querySelector<HTMLElement>('#cal-body'), dir, calHooks.renderView);
}

/** Einmal je Seitenaufbau: Ereignisse der Seitenleiste und ihr Erscheinen. */
export function wireSidebar(signal?: AbortSignal) {
  const aside = calState._container?.querySelector<HTMLElement>('#cal-sidebar');
  const page = calState._container?.querySelector<HTMLElement>('#calendar-page');
  if (!aside || !page) return;
  const afterFilter = () => { calHooks.renderToolbar!(); calHooks.renderView!(); };
  aside.addEventListener('click', (e) => {
    const day = (e.target as Element).closest?.<HTMLElement>('[data-mini-date]');
    if (day) { jumpToDate(day.dataset.miniDate!); return; }
    const step = (e.target as Element).closest?.<HTMLElement>('[data-mini-step]');
    if (step) {
      const base = calState._miniMonth ?? `${state.cursor!.slice(0, 7)}-01`;
      calState._miniMonth = addMonths(base, Number(step.dataset.miniStep));
      renderSidebar();
      return;
    }
    if ((e.target as Element).closest?.('[data-filter-manage-calendars]')) { openLocalCalendarsModal(); return; }
    if (toggleCalendarPersonChip((e.target as Element).closest?.<HTMLElement>('[data-filter="person"]'), aside)) { afterFilter(); return; }
    if ((e.target as Element).closest?.('[data-upnext-retry]')) { loadUpNext({ force: true }); renderSidebar(); return; }
    const row = (e.target as Element).closest?.<HTMLElement>('[data-upnext-id]');
    if (row) {
      const ev = (calState._upNext.events ?? []).find((x) => String(x.id) === row.dataset.upnextId
        && localDate(x.start_datetime) <= row.dataset.date! && eventEndDate(x) >= row.dataset.date!);
      if (ev) openEventDetail(ev, row);
    }
  }, { signal });
  aside.addEventListener('change', (e) => {
    if (applyCalendarFilterInput(e.target, aside)) afterFilter();
  }, { signal });
  calState._sidebarObserver?.disconnect();
  if (typeof ResizeObserver === 'function') {
    let shown: boolean | null = null;
    calState._sidebarObserver = new ResizeObserver(() => {
      const now = sidebarShown(aside);
      if (now === shown) return;
      const first = shown === null;
      shown = now;
      if (now) renderSidebar();
      // Der Zaehler am Filterknopf haengt daran, ob die Leiste steht
      // (activeFilterCount) - beim Wechsel der Breite neu, nicht beim Aufbau.
      if (first) return;
      // During a search one may be typing: building the head anew would replace
      // the field, its cursor and an open composition (#4038).
      if (calState.searchActive) calHooks.syncFilterCount!();
      else calHooks.renderToolbar!();
    });
    calState._sidebarObserver.observe(page);
    signal?.addEventListener('abort', () => calState._sidebarObserver?.disconnect(), { once: true });
  }
}
