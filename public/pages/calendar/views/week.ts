/**
 * The week view.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { hourGutterLabel, timeGridDayHeadHtml, timeGridHoursHtml, timeGridHourLinesHtml, timeGridNowLineHtml } from '/utils/time-grid.ts';
import { getReadableTextColor } from '/utils/color.ts';
import { state } from '../state.ts';
import type { CalendarEvent } from '../state.ts';
import { DAY_NAMES_SHORT, MOBILE_MEDIA_QUERY } from '../constants.ts';
import { addDays, dayHeadingText, mobileWeekDays, startOfWeekOf } from '../dates.ts';
import { eventsOnDay, isAllDayLike } from '../filters-model.ts';
import { chronological, clickedTime, layoutOverlaps, nowMinutes, occupiedRange, timeRangeForEvent, travelBlockRange } from '../time-text.ts';
import { bandSegments, isMarkerEvent, markerBandSegments } from '../bands.ts';
import { findScheduleEntryByKey, navigateToWasteOccurrence, openScheduleEntryDetailModal, renderScheduleChip, renderScheduleTimeBlock, renderWasteChip, scheduleBandLanes, scheduleBlockTimeRange, scheduleBlocksOnDay, scheduleEntriesOnDay, scheduleHasTimes, scheduleIsFullDayShift, wasteOccurrencesOnDay } from '../overlays.ts';
import { eventForChip, holidayLabelHtml, holidayTitleText, holidaysOnDay, renderTaskChip, tasksOnDay } from '../day-items.ts';
import { openTaskFromCalendar } from '../data.ts';
import { openEventDetail } from '../detail.ts';
import { switchToDayView } from '../period-title.ts';
import { handleGridKeydown, layoutScheduleBlocks, renderAllDayEvent, renderTravelBlock, renderWeekBand, renderWeekEvent, scrollToHour, travelFromNextDay, wireTimeGridCreate } from './time-grid.ts';

// --------------------------------------------------------
// Wochenansicht
// --------------------------------------------------------

export function renderWeekView(container: HTMLElement) {
  const isMobile = window.matchMedia(MOBILE_MEDIA_QUERY).matches;
  // Auf Mobile: 3-Tage-Fenster ab state.cursor statt vollem Mo-So
  const days = isMobile
    ? mobileWeekDays(state.cursor!)
    : (() => {
        const weekStart = startOfWeekOf(state.cursor!);
        return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
      })();
  const colCount = days.length;

  // Mehrtaegige Termine laufen als EIN Band ueber ihre Spalten (bandSegments),
  // die Zellen darunter tragen nur noch, was an einem Tag steht.
  const band = bandSegments(days);
  const markers = markerBandSegments(days);
  const alldayEvs: CalendarEvent[][] = days.map((d) =>
    eventsOnDay(d).filter((ev: CalendarEvent) => isAllDayLike(ev) && !band.events.has(ev) && !markers.events.has(ev))
  );
  const timedEvs: CalendarEvent[][] = days.map((d) =>
    eventsOnDay(d).filter((e: CalendarEvent) => !isAllDayLike(e) && !isMarkerEvent(e))
  );
  const travelOnly = days.map((d) => travelFromNextDay(d));
  const layouts = timedEvs.map((events, i) => layoutOverlaps([...events, ...travelOnly[i]], days[i]));
  const schedule = days.map((d) => scheduleEntriesOnDay(d));
  const scheduleChips = schedule.map((items) => state.scheduleDisplay === 'compact' ? items : items.filter((entry) => !scheduleHasTimes(entry) || scheduleIsFullDayShift(entry)));
  // Die Bloecke fragen scheduleBlocksOnDay(): eine Nachtschicht vom Vortag
  // steht am Folgetag als 00:00-bis-Endzeit-Block im Raster (#3137).
  const scheduleBlocks = days.map((d) => state.scheduleDisplay === 'blocks' ? scheduleBlocksOnDay(d).filter((entry) => scheduleHasTimes(entry) && !scheduleIsFullDayShift(entry)) : []);
  const scheduleLayouts = scheduleBlocks.map((items, i) => layoutScheduleBlocks(items, days[i]));
  const waste = days.map((d) => wasteOccurrencesOnDay(d));
  // EINE ZEILE GANZTAEGIGES, DER REST HINTER „+n" (Critique 2026-10-16, P2
  // mobil). Das Band stand bei vier Eintraegen an einem Tag 104px hoch und
  // schob 08:00 aus dem Bild (erster Termin y=266). Mobil zeigt jede Zelle
  // eingeklappt ihren ersten Eintrag und daneben „+n"; die Zahl und die
  // Beschriftung „ganztaegig" klappen die ganze Zeile auf und wieder zu.
  // Am Desktop (sieben Spalten, Platz in der Hoehe) bleibt alles offen.
  // Mehrtaegige Baender zaehlen mit: jedes stand in einer eigenen Zeile ueber
  // den Zellen, und drei davon schoben das Raster ebenso weit hinunter wie drei
  // Eintraege an einem Tag. Eingeklappt stehen sie deshalb als Eintrag in jeder
  // Zelle, die sie beruehren (`bandEvs`); erst aufgeklappt laufen sie wieder
  // als ein Band ueber ihre Spalten.
  const bandEvs: CalendarEvent[][] = days.map((d) => eventsOnDay(d).filter((ev: CalendarEvent) => isAllDayLike(ev) && band.events.has(ev)));
  // Marker lanes fold the same way (#4098); in a cell they stand last, so that a
  // folded cell shows an entry before it shows a thin line.
  const markerEvs: CalendarEvent[][] = days.map((d) => eventsOnDay(d).filter((ev: CalendarEvent) => markers.events.has(ev)));
  const alldayCounts = days.map((d, i) => holidaysOnDay(d).length + scheduleChips[i].length
    + waste[i].length + bandEvs[i].length + alldayEvs[i].length + tasksOnDay(d).length + markerEvs[i].length);
  const alldayFolds = isMobile && (alldayCounts.some((n) => n > 1) || band.laneCount + markers.laneCount > 1);
  const alldayOpen = alldayFolds && state.alldayExpanded;
  const alldayRowCount = (open: boolean) => (alldayFolds && !open ? 0 : band.laneCount + markers.laneCount) + 1;
  // Folded and open are two drawings, not one with a class: a band is a lane of
  // its own or an entry in each cell. The toggle draws the row again.
  const alldayRowInner = (open: boolean) => {
    const bandsFolded = alldayFolds && !open;
    const markerLaneCount = bandsFolded ? 0 : markers.laneCount;
    const cellRow = alldayRowCount(open);
    const alldayMore = (n: number) => (alldayFolds && n > 1
      ? `<button type="button" class="allday-more" data-allday-toggle aria-expanded="${open}"
           aria-label="${esc(t('calendar.moreEvents', { count: n - 1 }))}">+${n - 1}</button>`
      : '');
    const alldayLabel = alldayFolds
      ? `<button type="button" class="calendar-all-day-label calendar-all-day-label--toggle" data-allday-toggle aria-expanded="${open}" style="grid-row:1 / -1">
           <span>${t('calendar.allDayShort')}</span><i data-lucide="chevron-down" class="icon-sm" aria-hidden="true"></i>
         </button>`
      : `<div class="calendar-all-day-label" style="grid-row:1 / -1">${t('calendar.allDayShort')}</div>`;
    return `
        ${alldayLabel}
        ${days.map((d, i) => `<div class="allday-col" style="grid-column:${i + 2};grid-row:1 / -1" aria-hidden="true"></div>`).join('')}
        ${bandsFolded ? '' : markers.bands.map((seg) => renderWeekBand(seg, { marker: true })).join('')}
        ${bandsFolded ? '' : band.bands.map((seg) => renderWeekBand(seg, { rowOffset: markerLaneCount })).join('')}
        ${days.map((d, i) => `
          <div class="allday-cell" style="grid-column:${i + 2};grid-row:${cellRow}">
            ${holidaysOnDay(d).map((h) => `
              <div class="allday-holiday" style="--holi-color:${esc(h.color)};--holi-ink:${esc(getReadableTextColor(h.color))}" title="${esc(holidayTitleText(h))}">
                ${holidayLabelHtml(h)}
              </div>
            `).join('')}
            ${scheduleChips[i].map((entry) => renderScheduleChip(entry, 'allday-holiday', { showFullRange: true, clickable: true })).join('')}
            ${waste[i].map((occ) => renderWasteChip(occ)).join('')}
            ${bandsFolded ? bandEvs[i].map((ev) => renderAllDayEvent(ev, d)).join('') : ''}
            ${alldayEvs[i].map((ev) => renderAllDayEvent(ev, d)).join('')}
            ${tasksOnDay(d).map((task) => renderTaskChip(task)).join('')}
            ${bandsFolded ? markerEvs[i].map((ev) => renderAllDayEvent(ev, d)).join('') : ''}
            ${alldayMore(alldayCounts[i])}
          </div>
        `).join('')}
      `;
  };

  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', `
    <div class="week-view">
      <div class="week-view__header" id="week-header"
           style="display:grid;grid-template-columns:var(--cal-gutter-width) repeat(${colCount},1fr);">
        <div class="week-view__time-gutter"></div>
        ${days.map((d) => {
          const dt = new Date(d + 'T00:00:00');
          // Der Kopf fuehrt in den Tag - als Knopf, nicht nur als Klickflaeche.
          // Die Form (Kuerzel, Ziffer, Heute-Kreis) ist die des geteilten
          // Zeitrasters (utils/time-grid.ts), dieselbe wie im Schichtplan.
          return timeGridDayHeadHtml({
            dayName: DAY_NAMES_SHORT()[dt.getDay()],
            dayNum: dt.getDate(),
            isToday: d === state.today,
            attrs: { 'data-date': d, role: 'button', tabindex: '0', 'aria-label': t('calendar.monthOpenDay', { date: dayHeadingText(d, { long: true }) }) },
          });
        }).join('')}
      </div>
      <!-- Ganztägige Ereignisse -->
      <div class="allday-row allday-row--week${alldayFolds ? ' allday-row--fold' : ''}${alldayOpen ? ' is-expanded' : ''}" style="display:grid;grid-template-columns:var(--cal-gutter-width) repeat(${colCount},1fr);grid-template-rows:repeat(${alldayRowCount(alldayOpen)},auto);">
        ${alldayRowInner(alldayOpen)}
      </div>
      <div class="week-view__scroll page-scrollport" data-scroll-port="calendar-week" id="week-scroll">
        <div class="week-view__body">
          <div class="week-view__times">${timeGridHoursHtml(hourGutterLabel)}
          </div>
          <div class="week-view__columns" id="week-cols"
               style="display:grid;grid-template-columns:repeat(${colCount},1fr);">
            ${days.map((d, i) => `
              <div class="week-view__col" data-date="${d}">${timeGridHourLinesHtml()}
                ${chronological([
                  ...scheduleBlocks[i].map((entry) => ({ range: scheduleBlockTimeRange(entry, d), html: () => renderScheduleTimeBlock(entry, scheduleLayouts[i].get(entry), d) })),
                  ...[...timedEvs[i], ...travelOnly[i]].flatMap((ev) => {
                    const evLayout = layouts[i].get(ev);
                    const lanes = scheduleBandLanes(occupiedRange(ev, d), scheduleBlocks[i], scheduleLayouts[i], d);
                    const travel = travelBlockRange(ev, d);
                    const items: Array<{ range: { start: number; end: number }; html: () => string }> = [];
                    if (travel) items.push({ range: travel, html: () => renderTravelBlock(ev, evLayout, d, lanes, 'week') });
                    if (!travelOnly[i].includes(ev)) items.push({ range: timeRangeForEvent(ev, d), html: () => renderWeekEvent(ev, evLayout, d, lanes) });
                    return items;
                  }),
                ])}
                ${d === state.today ? timeGridNowLineHtml(nowMinutes(), { id: 'now-line' }) : ''}
              </div>
            `).join('')}
          </div>
        </div>
      </div>
    </div>
  `);

  // Event-Delegation
  container.querySelector<HTMLElement>('#week-header')!.addEventListener('click', (e) => {
    const header = (e.target as Element).closest<HTMLElement>('.week-view__day-header[data-date]');
    if (header) switchToDayView(header.dataset.date!);
  });

  const weekCols = container.querySelector<HTMLElement>('#week-cols')!;
  weekCols.addEventListener('click', (e) => {
    // Ein Klick auf das Schichtband (E5) oeffnet die Detailansicht; der Rest
    // der Spalte gehoert der leeren Zeit - und die legt per Doppelklick oder
    // langem Druck an (wireTimeGridCreate), nicht per Einzelklick.
    const blockEl = (e.target as Element).closest<HTMLElement>('.schedule-time-block');
    if (blockEl) {
      const entry = findScheduleEntryByKey(blockEl.dataset.scheduleKey!);
      if (entry) openScheduleEntryDetailModal(entry);
      return;
    }
    const evEl = (e.target as Element).closest<HTMLElement>('.week-event');
    if (evEl) {
      const ev = eventForChip(evEl);
      if (ev) openEventDetail(ev, evEl);
    }
  });
  wireTimeGridCreate(weekCols, {
    scroller: container.querySelector<HTMLElement>('#week-scroll'),
    slotAt: (e) => {
      if ((e.target as Element | null)?.closest?.('.schedule-time-block, .week-event, .cal-travel-block')) return null;
      const col = (e.target as Element | null)?.closest?.<HTMLElement>('[data-date]');
      return col ? { date: col.dataset.date!, time: clickedTime(e, col), col } : null;
    },
  });

  const alldayRow = container.querySelector<HTMLElement>('.allday-row')!;
  alldayRow.addEventListener('click', (e) => {
    const foldToggle = (e.target as Element).closest<HTMLElement>('[data-allday-toggle]');
    if (foldToggle) {
      state.alldayExpanded = !alldayRow.classList.contains('is-expanded');
      alldayRow.classList.toggle('is-expanded', state.alldayExpanded);
      alldayRow.style.gridTemplateRows = `repeat(${alldayRowCount(state.alldayExpanded)},auto)`;
      alldayRow.replaceChildren();
      alldayRow.insertAdjacentHTML('beforeend', alldayRowInner(state.alldayExpanded));
      if (window.lucide) lucide.createIcons({ el: alldayRow });
      // The button that was pressed is gone, and an open row has no "+n": the
      // focus goes to the caption, which folds the row again.
      alldayRow.querySelector<HTMLElement>('.calendar-all-day-label--toggle')?.focus();
      return;
    }
    const taskChip = (e.target as Element).closest<HTMLElement>('.cal-task-chip');
    if (taskChip) {
      openTaskFromCalendar(taskChip.dataset.taskId!);
      return;
    }
    const wasteEl = (e.target as Element).closest<HTMLElement>('.waste-occurrence-chip');
    if (wasteEl) {
      navigateToWasteOccurrence(wasteEl.dataset.deepLink!);
      return;
    }
    // S-17: ein Schichtplan-Chip in Woche/Tag oeffnet jetzt dieselbe
    // Detailansicht, statt (wie bisher) nichts zu tun.
    const scheduleEl = (e.target as Element).closest<HTMLElement>('.schedule-entry');
    if (scheduleEl) {
      const entry = findScheduleEntryByKey(scheduleEl.dataset.scheduleKey!);
      if (entry) openScheduleEntryDetailModal(entry);
      return;
    }
    const evEl = (e.target as Element).closest<HTMLElement>('.allday-event');
    if (evEl) {
      const ev = eventForChip(evEl);
      if (ev) openEventDetail(ev, evEl);
    }
  });

  container.querySelector<HTMLElement>('.week-view')!.addEventListener('keydown', handleGridKeydown);

  // Scrollen zu aktueller Zeit
  scrollToHour(container.querySelector<HTMLElement>('#week-scroll')!, container.querySelector<HTMLElement>('.week-view__body')!);
  // Zwei Aufrufer (renderView, das Bild des Nachbarn beim Wisch): die Zeichen
  // entstehen hier, nicht bei jedem Aufrufer.
  if (window.lucide) lucide.createIcons({ el: container });
}
