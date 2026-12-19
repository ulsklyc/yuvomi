/**
 * The week view.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { t, getLocale } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { HOUR_VAR, hourGutterLabel, timeGridDayHeadHtml, timeGridHoursHtml, timeGridHourLinesHtml, timeGridNowLineHtml } from '/utils/time-grid.js';
import { getReadableTextColor } from '/utils/color.js';
import { state } from '../state.ts';
import type { CalendarEvent } from '../state.ts';
import { DAY_NAMES_SHORT, FULL_WEEK_FIRST_HOUR, FULL_WEEK_MIN_HOUR_HEIGHT, FULL_WEEK_VISIBLE_HOURS, MOBILE_MEDIA_QUERY } from '../constants.ts';
import { addDays, dayHeadingText, mobileWeekDays, startOfWeekOf } from '../dates.ts';
import { eventsOnDay, isAllDayLike } from '../filters-model.ts';
import { chronological, clickedTime, layoutOverlaps, nowMinutes, timeRangeForEvent } from '../time-text.ts';
import { bandSegments } from '../bands.ts';
import { findScheduleEntryByKey, navigateToWasteOccurrence, openScheduleEntryDetailModal, renderScheduleChip, renderScheduleTimeBlock, renderWasteChip, scheduleBandLanes, scheduleBlockTimeRange, scheduleBlocksOnDay, scheduleEntriesOnDay, scheduleHasTimes, scheduleIsFullDayShift, wasteOccurrencesOnDay } from '../overlays.ts';
import { eventForChip, holidaysOnDay, renderTaskChip, tasksOnDay } from '../day-items.ts';
import { openTaskFromCalendar } from '../data.ts';
import { openEventDetail } from '../detail.ts';
import { getWeekNumber, switchToDayView } from '../period-title.ts';
import { handleGridKeydown, layoutScheduleBlocks, layoutTimetable, renderAllDayEvent, renderWeekBand, renderWeekEvent, scrollToHour, wireTimeGridCreate } from './time-grid.ts';

// --------------------------------------------------------
// Wochenansicht
// --------------------------------------------------------

export function renderWeekView(container: HTMLElement) {
  const isMobile = window.matchMedia(MOBILE_MEDIA_QUERY).matches;
  // Die volle Telefonwoche (Einstellung, mobileWeekDays): sieben schmale
  // Spalten, Kopf als Buchstabe ueber der Ziffer, die Kalenderwoche in der
  // Ecke und eine Stundenhoehe, bei der 07 bis 22 Uhr ohne Scrollen passen.
  const full = isMobile && state.mobileFullWeek;
  const narrowDay = full ? new Intl.DateTimeFormat(getLocale(), { weekday: 'narrow', timeZone: 'UTC' }) : null;
  // Auf Mobile: 3-Tage-Fenster ab state.cursor statt vollem Mo-So (oder,
  // eingeschaltet, die volle Woche ab dem Wochenstart)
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
  const alldayEvs: CalendarEvent[][] = days.map((d) =>
    eventsOnDay(d).filter((ev: CalendarEvent) => isAllDayLike(ev) && !band.events.has(ev))
  );
  const timedEvs: CalendarEvent[][] = days.map((d) =>
    eventsOnDay(d).filter((e: CalendarEvent) => !isAllDayLike(e))
  );
  const layouts = timedEvs.map((events, i) => layoutOverlaps(events, days[i]));
  const schedule = days.map((d) => scheduleEntriesOnDay(d));
  const scheduleChips = schedule.map((items) => state.scheduleDisplay === 'compact' ? items : items.filter((entry) => !scheduleHasTimes(entry) || scheduleIsFullDayShift(entry)));
  // Die Bloecke fragen scheduleBlocksOnDay(): eine Nachtschicht vom Vortag
  // steht am Folgetag als 00:00-bis-Endzeit-Block im Raster (#3137).
  const scheduleBlocks = days.map((d) => state.scheduleDisplay === 'blocks' ? scheduleBlocksOnDay(d).filter((entry) => scheduleHasTimes(entry) && !scheduleIsFullDayShift(entry)) : []);
  const scheduleLayouts = scheduleBlocks.map((items, i) => layoutScheduleBlocks(items, days[i]));
  // Volle Telefonwoche: Schichten und Termine in einer gemeinsamen Packung
  // statt Baendern am Rand (layoutTimetable).
  const timetable = full ? days.map((d, i) => layoutTimetable(scheduleBlocks[i], timedEvs[i], d)) : null;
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
  const alldayCounts = days.map((d, i) => holidaysOnDay(d).length + scheduleChips[i].length
    + waste[i].length + bandEvs[i].length + alldayEvs[i].length + tasksOnDay(d).length);
  const alldayFolds = isMobile && (alldayCounts.some((n) => n > 1) || band.laneCount > 1);
  const alldayOpen = alldayFolds && state.alldayExpanded;
  const bandsFolded = alldayFolds && !alldayOpen;
  const laneCount = bandsFolded ? 0 : band.laneCount;
  const alldayMore = (n: number) => (alldayFolds && n > 1
    ? `<button type="button" class="allday-more" data-allday-toggle aria-expanded="${alldayOpen}"
         aria-label="${esc(t('calendar.moreEvents', { count: n - 1 }))}">+${n - 1}</button>`
    : '');
  const alldayLabel = alldayFolds
    ? `<button type="button" class="calendar-all-day-label calendar-all-day-label--toggle" data-allday-toggle aria-expanded="${alldayOpen}" style="grid-row:1 / -1"${full ? ` aria-label="${esc(t('calendar.allDayShort'))}"` : ''}>
         ${full ? '' : `<span>${t('calendar.allDayShort')}</span>`}<i data-lucide="chevron-down" class="icon-sm" aria-hidden="true"></i>
       </button>`
    : `<div class="calendar-all-day-label" style="grid-row:1 / -1"${full ? ` aria-label="${esc(t('calendar.allDayShort'))}"` : ''}>${full ? '' : t('calendar.allDayShort')}</div>`;

  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', `
    <div class="week-view${full ? ' week-view--full' : ''}">
      <div class="week-view__header" id="week-header"
           style="display:grid;grid-template-columns:var(--cal-gutter-width) repeat(${colCount},1fr);">
        <div class="week-view__time-gutter">${full ? weekNumberCornerHtml(days) : ''}</div>
        ${days.map((d) => {
          const dt = new Date(d + 'T00:00:00');
          // Der Kopf fuehrt in den Tag - als Knopf, nicht nur als Klickflaeche.
          // Die Form (Kuerzel, Ziffer, Heute-Kreis) ist die des geteilten
          // Zeitrasters (utils/time-grid.js), dieselbe wie im Schichtplan.
          return timeGridDayHeadHtml({
            dayName: narrowDay
              ? narrowDay.format(new Date(Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate())))
              : DAY_NAMES_SHORT()[dt.getDay()],
            dayNum: dt.getDate(),
            isToday: d === state.today,
            attrs: { 'data-date': d, role: 'button', tabindex: '0', 'aria-label': t('calendar.monthOpenDay', { date: dayHeadingText(d, { long: true }) }) },
          });
        }).join('')}
      </div>
      <!-- Ganztägige Ereignisse -->
      <div class="allday-row allday-row--week${alldayFolds ? ' allday-row--fold' : ''}${alldayOpen ? ' is-expanded' : ''}" style="display:grid;grid-template-columns:var(--cal-gutter-width) repeat(${colCount},1fr);grid-template-rows:repeat(${laneCount + 1},auto);">
        ${alldayLabel}
        ${days.map((d, i) => `<div class="allday-col" style="grid-column:${i + 2};grid-row:1 / -1" aria-hidden="true"></div>`).join('')}
        ${bandsFolded ? '' : band.bands.map(renderWeekBand).join('')}
        ${days.map((d, i) => `
          <div class="allday-cell" style="grid-column:${i + 2};grid-row:${laneCount + 1}">
            ${holidaysOnDay(d).map((h) => `
              <div class="allday-holiday" style="--holi-color:${esc(h.color)};--holi-ink:${esc(getReadableTextColor(h.color))}" title="${esc(h.name)}">
                <span>${esc(h.name)}</span>
              </div>
            `).join('')}
            ${scheduleChips[i].map((entry) => renderScheduleChip(entry, 'allday-holiday', { showFullRange: true, clickable: true })).join('')}
            ${waste[i].map((occ) => renderWasteChip(occ)).join('')}
            ${bandsFolded ? bandEvs[i].map((ev) => renderAllDayEvent(ev, d)).join('') : ''}
            ${alldayEvs[i].map((ev) => renderAllDayEvent(ev, d)).join('')}
            ${tasksOnDay(d).map((task) => renderTaskChip(task)).join('')}
            ${alldayMore(alldayCounts[i])}
          </div>
        `).join('')}
      </div>
      <div class="week-view__scroll page-scrollport" data-scroll-port="calendar-week" id="week-scroll">
        <div class="week-view__body">
          <div class="week-view__times">${timeGridHoursHtml(full ? fullWeekHourLabel : hourGutterLabel)}
          </div>
          <div class="week-view__columns" id="week-cols"
               style="display:grid;grid-template-columns:repeat(${colCount},1fr);">
            ${days.map((d, i) => `
              <div class="week-view__col" data-date="${d}">${timeGridHourLinesHtml()}
                ${chronological([
                  ...scheduleBlocks[i].map((entry) => ({ range: scheduleBlockTimeRange(entry, d), html: () => (timetable
                    ? renderScheduleTimeBlock(entry, timetable[i].get(entry) ?? null, d, { wide: true })
                    : renderScheduleTimeBlock(entry, scheduleLayouts[i].get(entry), d)) })),
                  ...timedEvs[i].map((ev) => ({ range: timeRangeForEvent(ev, d), html: () => (timetable
                    ? renderWeekEvent(ev, timetable[i].get(ev) ?? null, d, 0, { narrow: true })
                    : renderWeekEvent(ev, layouts[i].get(ev), d, scheduleBandLanes(timeRangeForEvent(ev, d), scheduleBlocks[i], scheduleLayouts[i], d))) })),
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
      if ((e.target as Element | null)?.closest?.('.schedule-time-block, .week-event')) return null;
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
      for (const btn of alldayRow.querySelectorAll<HTMLElement>('[data-allday-toggle]')) {
        btn.setAttribute('aria-expanded', String(state.alldayExpanded));
      }
      // Die „+n"-Knoepfe verschwinden beim Aufklappen: der Fokus bleibt bei
      // der Beschriftung, die die Zeile wieder zuklappt.
      if (foldToggle.classList.contains('allday-more')) alldayRow.querySelector<HTMLElement>('.calendar-all-day-label--toggle')?.focus();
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

  // Scrollen zu aktueller Zeit - in der vollen Telefonwoche auf 07 Uhr, mit
  // einer Stundenhoehe, die bis 22 Uhr reicht (fitFullWeekHours).
  const weekScroll = container.querySelector<HTMLElement>('#week-scroll')!;
  const weekBody = container.querySelector<HTMLElement>('.week-view__body')!;
  if (!full || !wireFullWeekHours(weekScroll, weekBody)) scrollToHour(weekScroll, weekBody);
  // Zwei Aufrufer (renderView, das Bild des Nachbarn beim Wisch): die Zeichen
  // entstehen hier, nicht bei jedem Aufrufer.
  if (window.lucide) lucide.createIcons({ el: container });
}

/**
 * Die Kalenderwoche in der Ecke ueber der Stundenspalte (volle Telefonwoche).
 * Gezaehlt wird am vierten Spaltentag: bei Wochenstart Montag ist das der
 * Donnerstag, an dem ISO 8601 die Woche festmacht; bei Sonntag oder Samstag
 * liegt er in der ISO-Woche, der die meisten sichtbaren Tage angehoeren.
 */
function weekNumberCornerHtml(days: string[]): string {
  const week = getWeekNumber(days[Math.min(3, days.length - 1)]);
  return `<span class="week-view__week-num">${esc(t('calendar.weekNumberShort', { week }))}</span>`;
}

/**
 * DIE STUNDE PASST SICH DEM SCHIRM AN (volle Telefonwoche). 07 bis 22 Uhr
 * stehen ohne Scrollen da; was davor und danach liegt, erreicht man per
 * Scrollen. Die Hoehe ist der sichtbare Teil des Ports (ohne den Nachlauf der
 * schwebenden Tab-Leiste, wie in scrollGridToNow) durch 16 Stunden, nie unter
 * FULL_WEEK_MIN_HOUR_HEIGHT. Gesetzt wird --cal-hour-height am Raster selbst;
 * alles darin rechnet per calc() dagegen (utils/time-grid.js).
 * @returns die Stundenhoehe in px, oder 0, wenn der Port (noch) keine Hoehe hat
 */
function fitFullWeekHours(scroll: HTMLElement, body: HTMLElement): number {
  let covered = 0;
  try {
    covered = parseFloat(getComputedStyle(scroll).scrollPaddingBlockEnd) || 0;
  } catch { /* ohne Stilauskunft (Tests): nichts verdeckt */ }
  const visible = scroll.clientHeight - covered;
  if (!(visible > 0)) return 0;
  const hour = Math.max(FULL_WEEK_MIN_HOUR_HEIGHT, visible / FULL_WEEK_VISIBLE_HOURS);
  body.style.setProperty(HOUR_VAR, `${hour}px`);
  return hour;
}

/**
 * Passt die Stundenhoehe an, scrollt auf 07 Uhr und haelt beides bei
 * Groessenwechseln (Drehen, ein- und ausfahrende Browserleiste) - dort ohne
 * den Leser wieder nach oben zu reissen: die Scrollposition waechst mit.
 * @returns false, wenn der Port keine Hoehe hat (dann gilt scrollToHour)
 */
function wireFullWeekHours(scroll: HTMLElement, body: HTMLElement): boolean {
  let hour = fitFullWeekHours(scroll, body);
  if (!hour) return false;
  scroll.scrollTop = FULL_WEEK_FIRST_HOUR * hour;
  if (typeof ResizeObserver !== 'function') return true;
  const observer = new ResizeObserver(() => {
    if (!scroll.isConnected) { observer.disconnect(); return; }
    const next = fitFullWeekHours(scroll, body);
    if (next && next !== hour) {
      scroll.scrollTop = scroll.scrollTop * (next / hour);
      hour = next;
    }
  });
  observer.observe(scroll);
  return true;
}

/**
 * Die Stundenspalte der vollen Telefonwoche: nur die Stunde („07", „22"), wie
 * die Stundenleiste eines Stundenplans. Im 12-Stunden-Format bleibt die kurze
 * Form („8 AM"), die die Stunde ohne Tageshaelfte nicht eindeutig waere.
 */
function fullWeekHourLabel(hour: number): string {
  const label = hourGutterLabel(hour);
  const clock = String(label).match(/^(\d{1,2})[:.]00$/);
  return clock ? clock[1].padStart(2, '0') : label;
}
