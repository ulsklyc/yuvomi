/**
 * Swiping between periods: the neighbour period, prefetched and drawn as a ghost.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { api } from '/api.js';
import { parkPeriodGhost } from '/utils/period-swipe.ts';
import { localizeBirthdayEvent } from '/utils/birthday-event.ts';
import { applyPendingCalendarDeleteOverlay } from '/utils/calendar-delete.ts';
import { calState, state } from '../state.ts';
import type { CalendarEvent, CalendarHoliday, CalendarPageState, CalendarScheduleEntry, CalendarScheduleWarning, CalendarWasteOccurrence } from '../state.ts';
import { PERIOD_SWIPE_VIEWS } from '../constants.ts';
import { getRangeForView, isMonthSplit, neighborCursor } from '../dates.ts';
import { _dayIndex, buildDayIndex, scheduleEnabled, wasteEnabled } from '../filters-model.ts';
import { fetchWindow, scheduleForRange, schedulePath } from '../data.ts';
import { navigate } from '../navigation.ts';
import { fitMonthDayCells } from './month-fit.ts';
import { renderMonthView } from './month.ts';
import { renderWeekView } from './week.ts';
import { fitDayBlocks, renderBlocksView } from './blocks.ts';
import { renderDayView } from './day.ts';

// --------------------------------------------------------
// Blaettern per Wisch: der Nachbarzeitraum (Critique R21, D2)
// --------------------------------------------------------
//
// Der Wisch zog bis hierher die ganze Ansicht samt Stundenachse ~110px weit
// gedaempft mit, daneben stand leere Flaeche, und der neue Zeitraum kam erst
// nach Loslassen und Laden. Jetzt liegen die Daten der beiden Nachbarn schon
// bereit (nach jedem Zeichnen, nur an Touch-Geraeten), und zu Beginn der Geste
// entsteht aus ihnen ein fertiges Panel desselben Renderers - der Nachbar, der
// mit dem Finger hereinzieht. Er ist ein Bild: ohne ids, inert, aria-hidden;
// nach dem Einrasten baut navigate() den Zeitraum wie bisher wirklich auf, an
// derselben Stelle. Ohne vorgeladene Daten (erste Sekunde, Netzfehler) bleibt
// es beim bisherigen Wisch.

/** Was beim Blaettern steht: Stundenachse, Ecke ueber ihr, Ganztags-Beschriftung, Wochentage. */
export const CAL_SWIPE_AXIS = '.month-weekdays, .week-view__time-gutter, .calendar-all-day-label, .week-view__times, .day-view__times';

/** Wie lange vorgeladene Nachbarn gelten (ms) - danach wird neu gefragt. */
const NEIGHBOR_TTL_MS = 60_000;

/** Bereichsschluessel `${from}|${to}` -> { at, data } */
export const _neighborData = new Map<string, { at: number; data: NeighborPeriod }>();

/** The data of one period as the swipe needs it; the fields are the ones loadRange() sets. */
export interface NeighborPeriod {
  from: string;
  to: string;
  events: CalendarEvent[];
  holidays: CalendarHoliday[];
  scheduleEntries: CalendarScheduleEntry[];
  scheduleWarnings: CalendarScheduleWarning[];
  wasteOccurrences: CalendarWasteOccurrence[];
}

function canPagePeriods() {
  return Boolean(calState._container?.isConnected) && !calState.searchActive && PERIOD_SWIPE_VIEWS.has(state.view)
    && typeof navigator !== 'undefined' && (navigator.maxTouchPoints ?? 0) > 0;
}

/** Die Daten eines Zeitraums, wie loadRange() sie fragt - ohne den Zustand anzufassen. */
async function fetchPeriodData(from: string, to: string): Promise<NeighborPeriod> {
  const win = fetchWindow(from, to);
  const [evRes, holRes, scheduleRes, wasteRes] = await Promise.all([
    api.get(`/calendar?from=${win.from}&to=${win.to}`),
    api.get(`/calendar/holidays?from=${from}&to=${to}`).catch(() => ({ data: [] })),
    scheduleEnabled()
      ? api.get(schedulePath(from, to)).catch(() => ({ data: { entries: [] } }))
      : Promise.resolve({ data: { entries: [] } }),
    wasteEnabled()
      ? api.get(`/waste/occurrences?from=${win.from}&to=${win.to}`).catch(() => ({ data: [] }))
      : Promise.resolve({ data: [] }),
  ]);
  const schedule = scheduleForRange(scheduleRes.data, from);
  return {
    from, to,
    events: (evRes.data ?? []).map(localizeBirthdayEvent),
    holidays: holRes.data ?? [],
    scheduleEntries: schedule.entries,
    scheduleWarnings: schedule.warnings,
    wasteOccurrences: wasteRes.data ?? [],
  };
}

function freshNeighbor(key: string): NeighborPeriod | null {
  const hit = _neighborData.get(key);
  return hit && performance.now() - hit.at < NEIGHBOR_TTL_MS ? hit.data : null;
}

export function scheduleNeighborPrefetch() {
  clearTimeout(calState._neighborTimer);
  // Jedes Zeichnen kann zeigen, was die Bilder zeigen (Filter, Titel, Zeitraum).
  clearGhostCache();
  if (!canPagePeriods()) return;
  calState._neighborTimer = setTimeout(prefetchNeighbors, 150);
}

/**
 * DIE BILDER ENTSTEHEN IM LEERLAUF, NICHT UNTER DEM FINGER. Am Beginn der
 * Geste gebaut, kostete ein Nachbar am 4x gedrosselten Telefon 50-70ms - der
 * erste Frame des Zugs kam zu spaet. Nach dem Vorladen baut der Leerlauf beide
 * vor; die Geste nimmt sie, solange Ansicht, Zeitraum und Darstellung noch
 * dieselben sind (ghostKey), sonst baut sie selbst.
 */
const _ghostCache = new Map<number, { key: string; el: HTMLElement; parked: boolean }>();

function ghostKey(dir: number) {
  return [state.view, state.cursor, dir, calState._monthCollapsed, state.monthTitles, state.alldayExpanded, isMonthSplit()].join('|');
}

function prebuildGhosts() {
  const idle = typeof requestIdleCallback === 'function'
    ? (cb: () => void) => requestIdleCallback(cb, { timeout: 600 })
    : (cb: () => void) => setTimeout(cb, 50);
  for (const dir of [1, -1]) {
    idle(() => {
      if (!canPagePeriods()) return;
      const key = ghostKey(dir);
      if (_ghostCache.get(dir)?.key === key) return;
      dropCachedGhost(dir);
      const el = buildPeriodGhost(dir);
      if (!el) return;
      // GEPARKT, NICHT NUR GEBAUT (R21 S8): Stil, Layout und das Vermessen der
      // Zellen fallen hier in den Leerlauf statt in den ersten Zugframe
      // (parkPeriodGhost, utils/period-swipe.ts).
      const surface = calState._container?.querySelector<HTMLElement>('#cal-body');
      const parked = surface ? parkPeriodGhost(surface, el, alignPeriodGhost) : false;
      _ghostCache.set(dir, { key, el, parked });
    });
  }
}

/** Ein vorgebautes Bild verwerfen - ein geparktes geht dabei aus dem Traeger. */
function dropCachedGhost(dir: number) {
  const hit = _ghostCache.get(dir);
  _ghostCache.delete(dir);
  if (hit?.parked) hit.el.remove();
}

function clearGhostCache() {
  for (const dir of [..._ghostCache.keys()]) dropCachedGhost(dir);
}

export async function prefetchNeighbors() {
  if (!canPagePeriods()) return;
  // Der gezeigte Zeitraum ist nach dem naechsten Schritt selbst ein Nachbar.
  if (!state.loadError && state.rangeFrom) {
    _neighborData.set(`${state.rangeFrom}|${state.rangeTo}`, {
      at: performance.now(),
      data: {
        from: state.rangeFrom, to: state.rangeTo, events: state.events, holidays: state.holidays,
        scheduleEntries: state.scheduleEntries, scheduleWarnings: state.scheduleWarnings,
        wasteOccurrences: state.wasteOccurrences,
      },
    });
  }
  // BEIDE NACHBARN IN EINEM ABRUF (Critique R21 S8). Je Nachbar fragte das
  // Vorladen vier Quellen (Termine, Feiertage, Schichtplan, Abfall) - nach
  // jedem Zeichnen am Telefon bis zu acht Anfragen fuer zwei Zeitraeume, neben
  // den fuenf des gezeigten. Fehlen beide, fragt EIN Abruf ueber die Spanne vom
  // vorigen bis zum naechsten Zeitraum; jeder Nachbar behaelt seine eigenen
  // Grenzen (`from`/`to`), und buildDayIndex() klammert die Termine darauf -
  // was ueber den Rand reicht, zeigt das Bild nicht.
  const missing = [1, -1]
    .map((dir) => getRangeForView(state.view, neighborCursor(dir)))
    .filter(({ from, to }) => !freshNeighbor(`${from}|${to}`));
  if (missing.length) {
    const from = missing.reduce((min, r) => (r.from < min ? r.from : min), missing[0].from);
    const to = missing.reduce((max, r) => (r.to > max ? r.to : max), missing[0].to);
    try {
      const data = await fetchPeriodData(from, to);
      const at = performance.now();
      for (const r of missing) _neighborData.set(`${r.from}|${r.to}`, { at, data: { ...data, from: r.from, to: r.to } });
    } catch {
      // Kein Nachbar - der Wisch faellt auf das Nachladen zurueck.
    }
  }
  // Nur die juengsten Zeitraeume behalten.
  while (_neighborData.size > 6) _neighborData.delete(_neighborData.keys().next().value!);
  prebuildGhosts();
}

/** Der Nachbar fuer die Geste: das vorgebaute Bild, wenn es noch stimmt, sonst ein frisches. */
export function periodGhost(dir: number) {
  const hit = _ghostCache.get(dir);
  _ghostCache.delete(dir);
  if (hit && hit.key === ghostKey(dir) && canPagePeriods()) return hit.el;
  if (hit?.parked) hit.el.remove();
  return buildPeriodGhost(dir);
}

/**
 * Der Nachbarzeitraum als fertiges Panel, gezeichnet vom Renderer der Ansicht
 * mit SEINEN Daten - fuer die Dauer des Zeichnens stehen sie im Zustand, danach
 * gilt wieder der gezeigte Zeitraum. `null`, solange keine Daten bereitliegen.
 */
export function buildPeriodGhost(dir: number, host: HTMLElement = document.createElement('div')) {
  if (!canPagePeriods()) return null;
  const cursor = neighborCursor(dir);
  const { from, to } = getRangeForView(state.view, cursor);
  const data = freshNeighbor(`${from}|${to}`);
  if (!data) return null;
  const keys: Array<keyof CalendarPageState> = ['cursor', 'events', 'holidays', 'scheduleEntries', 'scheduleWarnings', 'wasteOccurrences', 'wasteLoadError', 'rangeFrom', 'rangeTo', 'loadError'];
  const saved = Object.fromEntries(keys.map((k) => [k, state[k]]));
  const liveObserver = calState._monthGridResizeObserver;
  try {
    Object.assign(state, {
      cursor, events: data.events, holidays: data.holidays, scheduleEntries: data.scheduleEntries,
      scheduleWarnings: data.scheduleWarnings, wasteOccurrences: data.wasteOccurrences, wasteLoadError: null,
      rangeFrom: data.from, rangeTo: data.to, loadError: null,
    });
    applyPendingCalendarDeleteOverlay(state);
    buildDayIndex();
    if (state.view === 'month') renderMonthView(host);
    else if (state.view === 'week') renderWeekView(host);
    else if (state.view === 'blocks') renderBlocksView(host);
    else renderDayView(host);
  } finally {
    _dayIndex.active = false;
    Object.assign(state, saved);
    // renderMonthView hat den Beobachter des lebenden Rasters abgehaengt und
    // einen an das Bild gehaengt - zurueck an das lebende.
    if (calState._monthGridResizeObserver !== liveObserver) {
      calState._monthGridResizeObserver?.disconnect();
      calState._monthGridResizeObserver = liveObserver;
      const liveGrid = calState._container?.querySelector('#month-grid');
      if (liveObserver && liveGrid) liveObserver.observe(liveGrid);
    }
  }
  // Das Panel ist das erste Kind; die Tagesliste des Telefon-Monats steht und gehoert nicht dazu.
  const panel = host.firstElementChild as HTMLElement | null;
  if (!panel) return null;
  if (window.lucide) lucide.createIcons({ el: panel });
  panel.removeAttribute('id');
  for (const el of panel.querySelectorAll('[id]')) el.removeAttribute('id');
  return panel;
}

/**
 * Der Weg eines Blatts: in der Woche ohne die stehende Stundenachse, damit die
 * Spalten des Nachbarn an die eigenen anschliessen statt eine leere
 * Achsenbreite dazwischen zu lassen. Der Monat blaettert um seine ganze Breite.
 *
 * DER TAG BLAETTERT UM SEINE SPALTE (R21 S9a). Er stand auf der ganzen Breite
 * ("eine Karte") - seine Stundenachse steht aber wie die der Woche
 * (CAL_SWIPE_AXIS), und so zogen zwischen der alten und der neuen Tagesspalte
 * der Kartenrand beider Karten und die leere Achsenflaeche des Nachbarn mit:
 * im Einrastframe die Kartenluecke aus S2, gemessen 76px bei 390. Jetzt ist der
 * Weg die Spaltenbreite, und alignPeriodGhost schneidet dem Nachbarn Rand und
 * Achsenflaeche ab - die neue Spalte schliesst an die alte an.
 */
export function periodSpan(live: HTMLElement) {
  const width = live.getBoundingClientRect().width;
  if (state.view === 'day') return live.querySelector<HTMLElement>('.day-view__col')?.getBoundingClientRect().width ?? width;
  if (state.view !== 'week') return width;
  return width - (live.querySelector<HTMLElement>('.week-view__times')?.getBoundingClientRect().width ?? 0);
}

/** The scrollport of a panel. In the "Blocks" view it is the panel itself, elsewhere it sits inside. */
const scrollportOf = (panel: HTMLElement) => (panel.matches('.page-scrollport')
  ? panel : panel.querySelector<HTMLElement>('.page-scrollport'));

/**
 * Der Nachbar steht im Dokument: dieselbe Uhrzeit auf derselben Hoehe wie im
 * Panel (eine andere Ganztags-Zeile verschiebt sein Raster), und am Desktop-
 * Monat vermessen die Zellen ihre Chips wie im lebenden Raster.
 */
export function alignPeriodGhost(ghost: HTMLElement & { _fittedWidth?: number }, live: HTMLElement) {
  const lp = scrollportOf(live);
  const gp = scrollportOf(ghost);
  if (lp && gp && state.view !== 'month') {
    gp.scrollTop = lp.scrollTop + (gp.getBoundingClientRect().top - lp.getBoundingClientRect().top);
  }
  // Im Tag zeigt der Nachbar nur seine Spalte (periodSpan): Kartenrand und
  // Achsenflaeche davor sind abgeschnitten, sonst laege seine leere Achse ueber
  // dem Ende der alten Spalte. Gemessen am Panel - der Nachbar hat dieselbe Form.
  if (state.view === 'day') {
    const col = live.querySelector<HTMLElement>('.day-view__col');
    const inset = col ? Math.round(col.getBoundingClientRect().left - live.getBoundingClientRect().left) : 0;
    ghost.style.clipPath = inset > 0 ? `inset(0 0 0 ${inset}px)` : '';
  }
  if (state.view === 'blocks') fitDayBlocks(ghost);
  // Im Leerlauf geparkt, sind die Zellen schon vermessen - fuer genau diese
  // Breite. Ein zweites Vermessen beim Aufdecken schriebe Klassen und Texte neu
  // und kostete den ersten Zugframe wieder ein Layout.
  const grid = ghost.querySelector<HTMLElement>('.month-grid');
  if (!grid) return;
  const width = Math.round(grid.getBoundingClientRect().width);
  if (ghost._fittedWidth === width) return;
  fitMonthDayCells(grid);
  ghost._fittedWidth = width;
}

/**
 * Der eingerastete Wisch baut den Zeitraum auf - und behaelt die Uhrzeit, die
 * man zuletzt sah: der Nachbar stand auf der Hoehe des Panels, der Neuaufbau
 * stellte das Raster sonst auf „jetzt" zurueck (scrollToHour), und das Bild
 * sprang nach dem Einrasten.
 */
export async function stepFromSwipe(bodyEl: HTMLElement, step: number) {
  // Der Nachbar unter dem Finger - nicht der fuer die Gegenrichtung, der noch geparkt steht.
  const ghost = bodyEl.querySelector<HTMLElement>('.period-swipe-ghost:not(.period-swipe-ghost--parked)');
  const shown = ghost && scrollportOf(ghost);
  const keep = shown && state.view !== 'month'
    ? { top: shown.scrollTop, y: shown.getBoundingClientRect().top }
    : null;
  await navigate(step, { swap: false });
  if (!keep) return;
  const port = bodyEl.querySelector<HTMLElement>('.page-scrollport');
  if (port) port.scrollTop = keep.top + (port.getBoundingClientRect().top - keep.y);
}
