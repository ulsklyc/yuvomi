/**
 * The day view and its rail of following days.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { t } from '/i18n.js';
import { esc, fmtLocation } from '/utils/html.ts';
import { hourOffset, hourGutterLabel, timeGridHoursHtml, timeGridHourLinesHtml } from '/utils/time-grid.ts';
import { getReadableTextColor } from '/utils/color.ts';
import { calState, state } from '../state.ts';
import type { CalendarEvent, CalendarScheduleEntry, CalendarWasteOccurrence } from '../state.ts';
import { DAY_RAIL_DAYS, VIEW_LABELS } from '../constants.ts';
import { chipAssigneeStack, chipAssigneeTitleSuffix, eventSurfaceStyle } from '../colors.ts';
import { addDays, eventGlyphsHtml } from '../dates.ts';
import { eventsOnDay, isAllDayLike } from '../filters-model.ts';
import { isMarkerEvent } from '../bands.ts';
import { chronological, clickedTime, eventTimeText, gridTimeText, layoutOverlaps, nowMinutes, occupiedRange, timeRangeForEvent, travelBlockRange } from '../time-text.ts';
import { bandInsetStyle, bandedEventBox, findScheduleEntryByKey, navigateToWasteOccurrence, openScheduleEntryDetailModal, renderScheduleChip, renderScheduleTimeBlock, renderWasteChip, scheduleBandLanes, scheduleBlockTimeRange, scheduleBlocksOnDay, scheduleEntriesOnDay, scheduleHasTimes, scheduleIsFullDayShift, wasteOccurrencesOnDay } from '../overlays.ts';
import { dayGroup, dayGroupIsEmpty, eventForChip, holidayLabelHtml, holidayTitleText, holidaysOnDay, occurrenceAttr, renderTaskChip, tasksOnDay } from '../day-items.ts';
import { openTaskFromCalendar } from '../data.ts';
import { eventBlockAttrs, openEventDetail } from '../detail.ts';
import { agendaDayHeadHtml, dayGroupHtml, handleDayRowActivation } from './agenda.ts';
import { dayEmptyHintText, handleGridKeydown, layoutScheduleBlocks, renderAllDayEvent, renderTravelBlock, scrollToHour, travelFromNextDay, wireTimeGridCreate } from './time-grid.ts';

// --------------------------------------------------------
// Tagesansicht
// --------------------------------------------------------

export function renderDayView(container: HTMLElement) {
  const dayEvs: CalendarEvent[] = eventsOnDay(state.cursor!);
  const allday  = dayEvs.filter((e) => isAllDayLike(e) || isMarkerEvent(e));
  const timed   = dayEvs.filter((e) => !isAllDayLike(e) && !isMarkerEvent(e));
  const travelOnly = travelFromNextDay(state.cursor!);
  const layout = layoutOverlaps([...timed, ...travelOnly], state.cursor!);
  const schedule: CalendarScheduleEntry[] = scheduleEntriesOnDay(state.cursor!);
  const scheduleChips = state.scheduleDisplay === 'compact' ? schedule : schedule.filter((entry) => !scheduleHasTimes(entry) || scheduleIsFullDayShift(entry));
  // Die Bloecke fragen scheduleBlocksOnDay(): eine Nachtschicht vom Vortag
  // steht am Folgetag als 00:00-bis-Endzeit-Block im Raster (#3137).
  const scheduleBlocks = state.scheduleDisplay === 'blocks' ? scheduleBlocksOnDay(state.cursor!).filter((entry) => scheduleHasTimes(entry) && !scheduleIsFullDayShift(entry)) : [];
  const scheduleLayout = layoutScheduleBlocks(scheduleBlocks, state.cursor!);
  const dayWaste: CalendarWasteOccurrence[] = wasteOccurrencesOnDay(state.cursor!);

  container.replaceChildren();
  // Kein eigener Datums-Header mehr: die Toolbar zeigt exakt dasselbe Datum
  // bereits als Ansichts-Label (Audit A1-18).
  container.insertAdjacentHTML('beforeend', `
    <div class="day-layout">
    <div class="day-view">
      ${(allday.length || scheduleChips.length || dayWaste.length || tasksOnDay(state.cursor!).length || holidaysOnDay(state.cursor!).length) ? `
      <div class="allday-row" style="display:grid;grid-template-columns:var(--cal-gutter-width) 1fr;">
        <div class="calendar-all-day-label">${t('calendar.allDayShort')}</div>
        <div class="allday-cell">
          ${holidaysOnDay(state.cursor!).map((h) => `
            <div class="allday-holiday" style="--holi-color:${esc(h.color)};--holi-ink:${esc(getReadableTextColor(h.color))}" title="${esc(holidayTitleText(h))}">
              ${holidayLabelHtml(h)}
            </div>
          `).join('')}
          ${scheduleChips.map((entry) => renderScheduleChip(entry, 'allday-holiday', { showFullRange: true, clickable: true })).join('')}
          ${dayWaste.map((occ) => renderWasteChip(occ)).join('')}
          ${allday.map((ev) => renderAllDayEvent(ev, state.cursor!, { reminder: true })).join('')}
          ${tasksOnDay(state.cursor!).map((task) => renderTaskChip(task)).join('')}
        </div>
      </div>` : ''}
      <div class="day-view__scroll page-scrollport" data-scroll-port="calendar-day" id="day-scroll">
        <div class="day-view__body">
          <div class="day-view__times">${timeGridHoursHtml(hourGutterLabel)}
          </div>
          <div class="day-view__col" data-date="${state.cursor}" id="day-col">${timeGridHourLinesHtml()}
            ${chronological([
              ...scheduleBlocks.map((entry) => ({ range: scheduleBlockTimeRange(entry, state.cursor!), html: () => renderScheduleTimeBlock(entry, scheduleLayout.get(entry), state.cursor!) })),
              ...[...timed, ...travelOnly].flatMap((ev) => {
                const evLayout = layout.get(ev);
                const lanes = scheduleBandLanes(occupiedRange(ev, state.cursor!), scheduleBlocks, scheduleLayout, state.cursor!);
                const travel = travelBlockRange(ev, state.cursor!);
                const items: Array<{ range: { start: number; end: number }; html: () => string }> = [];
                if (travel) items.push({ range: travel, html: () => renderTravelBlock(ev, evLayout, state.cursor!, lanes, 'day') });
                if (!travelOnly.includes(ev)) items.push({ range: timeRangeForEvent(ev, state.cursor!), html: () => renderDayEvent(ev, evLayout, state.cursor!, lanes) });
                return items;
              }),
            ])}
            ${dayEvs.length === 0 && schedule.length === 0 && scheduleBlocks.length === 0 ? `<div class="day-view__empty-hint" id="day-empty-hint" tabindex="-1" style="top:calc(${hourOffset(state.cursor === state.today ? nowMinutes() : 9 * 60)} + 16px)">${dayEmptyHintText()}</div>` : ''}
          </div>
          ${state.cursor === state.today ? `
            <div class="day-view__now-line" aria-hidden="true" style="top:${hourOffset(nowMinutes())};"></div>
            <div class="day-view__now-dot" aria-hidden="true" style="top:${hourOffset(nowMinutes())};"></div>
          ` : ''}
        </div>
      </div>
    </div>
    ${renderDayRail()}
    </div>
  `);

  // Die Seitenspalte traegt Agenda-Zeilen: dieselbe Aktivierung wie dort.
  const rail = container.querySelector<HTMLElement>('.day-rail');
  rail?.addEventListener('click', (e) => {
    if ((e.target as Element).closest('.day-rail__more')) {
      calState._container!.querySelector<HTMLElement>('#cal-view-tab-agenda')?.click();
      return;
    }
    handleDayRowActivation(e);
  });
  rail?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if ((e.target as Element).closest('.day-rail__more')) return;
    handleDayRowActivation(e, { keyboard: true });
  });

  container.querySelector<HTMLElement>('.allday-row')?.addEventListener('click', (e) => {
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
    // S-17: ein Schichtplan-Chip oeffnet jetzt dieselbe Detailansicht, statt
    // (wie bisher) nichts zu tun.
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

  const dayCol = container.querySelector<HTMLElement>('#day-col')!;
  dayCol.addEventListener('click', (e) => {
    // Ein Klick auf das Schichtband oeffnet die Detailansicht - siehe der
    // gleiche Kommentar in renderWeekView().
    const blockEl = (e.target as Element).closest<HTMLElement>('.schedule-time-block');
    if (blockEl) {
      const entry = findScheduleEntryByKey(blockEl.dataset.scheduleKey!);
      if (entry) openScheduleEntryDetailModal(entry);
      return;
    }
    const evEl = (e.target as Element).closest<HTMLElement>('.day-event');
    if (evEl) {
      const ev = eventForChip(evEl);
      if (ev) openEventDetail(ev, evEl);
    }
  });
  const day = state.cursor!;
  wireTimeGridCreate(dayCol, {
    scroller: container.querySelector<HTMLElement>('#day-scroll'),
    slotAt: (e) => {
      if ((e.target as Element | null)?.closest?.('.schedule-time-block, .day-event, .cal-travel-block')) return null;
      return { date: day, time: clickedTime(e, dayCol), col: dayCol };
    },
  });

  container.querySelector<HTMLElement>('.day-view')!.addEventListener('keydown', handleGridKeydown);

  scrollToHour(container.querySelector<HTMLElement>('#day-scroll')!, container.querySelector<HTMLElement>('.day-view__body')!);
}

/**
 * DIE FOLGETAGE NEBEN DEM TAG (Critique R16, 2026-10-05). Am Desktop war die
 * Tagesansicht eine einzelne 932px breite Spalte - die Telefonansicht, nur
 * breiter. Ab der Split-Schwelle steht rechts neben dem Stundenraster, was als
 * Naechstes kommt: die Tage nach dem gezeigten, in denselben Zeilen wie die
 * Agenda (dayGroup/dayGroupHtml), mit dem Namen der Agenda als Weg dorthin.
 * Tage ohne Eintrag fehlen wie in der Agenda; ist die ganze Spanne leer, sagt
 * die Spalte das. Unter der Schwelle ist sie ausgeblendet (calendar.css) -
 * mobil bleibt der Tag, wie er war.
 */
function renderDayRail() {
  const days = Array.from({ length: DAY_RAIL_DAYS }, (_, i) => addDays(state.cursor!, i + 1));
  const groups = days.map(dayGroup).filter((g) => !dayGroupIsEmpty(g));
  const label = VIEW_LABELS().agenda;
  return `
    <aside class="day-rail" aria-label="${esc(label)}">
      <h2 class="day-rail__title u-section-title">
        <button type="button" class="section-title-link day-rail__more">${esc(label)}<i data-lucide="chevron-right" aria-hidden="true"></i></button>
      </h2>
      ${groups.length ? groups.map((group) => `
        <div class="agenda-day">
          <h3 class="agenda-day__header ${group.date === state.today ? 'agenda-day__header--today' : ''}">
            ${agendaDayHeadHtml(group.date)}
          </h3>
          ${dayGroupHtml(group)}
        </div>`).join('') : `<p class="agenda-day__empty">${t('calendar.agendaEmpty')}</p>`}
    </aside>`;
}

/**
 * Ein Termin im Tagesraster: derselbe Block wie in der Woche - Toenung,
 * Vollton-Kante, Titel oben, Zeit darunter (DESIGN.md „Event-Bloecke").
 *
 * DIE GRAMMATIK GILT FUER JEDEN TERMIN ODER FUER KEINEN. Im Mockup trug genau
 * ein Event weder Kante noch Toenung (Screenshot 05) - hier kann das nicht
 * passieren, weil beide aus derselben `--ev-color` fallen, die
 * `resolveEventColor()` immer beantwortet (Ebene, Kalender oder App-Akzent).
 *
 * Hier stand bis 2026-09-24 eine eigene Kante als Element
 * (ein eigenes Spine-Span) NEBEN der `border-inline-start`, die der Block
 * inzwischen auch trug - zwei Farbstriche an einem Termin, und eine zweite
 * Bauart derselben Aussage. Jetzt traegt ihn die Kante allein.
 *
 * Die Zeit-/Ortszeile steht immer im Markup; ob sie Platz hat, entscheidet
 * die Hoehe des Blocks (Container-Query in calendar.css), nicht eine Dauer in
 * Minuten - die Stunde ist im Tag 40px, in der Woche 56px hoch. Eine
 * angeschnittene zweite Zeile ist schlechter als keine. Die Zugewiesenen
 * erscheinen erst ab einer Stunde.
 */
export function renderDayEvent(ev: CalendarEvent & { location?: string | null }, layout: { colIndex: number; totalCols: number } | null = null, dayStr: string | null = null, bandLanes = 0) {
  const { start, end } = timeRangeForEvent(ev, dayStr);
  const duration = Math.max(end - start, 30);
  const roomy = duration >= 60;

  const top    = hourOffset(start);
  const height = `calc(${hourOffset(duration)} - 4px)`;
  const cols   = layout?.totalCols ?? 1;
  const idx    = layout?.colIndex ?? 0;
  // Am Zeilenanfang 4px, am Ende 10px: der Balken laesst die Zeitachse an beiden
  // Raendern stehen, damit Stunden- und Now-Linie sichtbar hinter ihm weiterlaufen.
  // Hinter den Schichtbaendern, die der Termin beruehrt (E5, wie in der Woche).
  const { inset, width } = bandLanes
    ? bandedEventBox(layout, 4, 14)
    : { inset: `calc(${(idx / cols) * 100}% + 4px)`, width: `calc(${100 / cols}% - 14px)` };

  const place = ev.location ? ` · ${esc(fmtLocation(ev.location))}` : '';
  const timeText = gridTimeText(ev, dayStr);

  return `
    <div class="day-event${roomy ? '' : ' day-event--tight'}" data-id="${ev.id}"
         style="top:${top};height:${height};inset-inline-start:${inset};width:${width};${bandInsetStyle(bandLanes)}${eventSurfaceStyle(ev)}"
         title="${esc(ev.title)}${ev.location ? ' · ' + esc(fmtLocation(ev.location)) : ''}${chipAssigneeTitleSuffix(ev)}"${eventBlockAttrs(ev, eventTimeText(ev, dayStr), dayStr, { reminder: true })}${occurrenceAttr(ev)}>
      <span class="day-event__text">
        <span class="day-event__title">${eventGlyphsHtml(ev, { reminder: true })}<span class="day-event__name">${esc(ev.title)}</span></span>
        <span class="day-event__meta">${timeText}${place}</span>
      </span>
      ${roomy ? chipAssigneeStack(ev, { size: 20, maxVisible: 2 }) : ''}
    </div>
  `;
}
