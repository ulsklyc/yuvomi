/**
 * The week as day blocks: seven blocks, one per day, without an hour axis (#1757).
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { getReadableTextColor } from '/utils/color.ts';
import { clockText } from '/utils/date-format.ts';
import { calState, state } from '../state.ts';
import type { CalendarEvent } from '../state.ts';
import { DAY_NAMES_SHORT, readOnly } from '../constants.ts';
import { chipAssigneeStack, chipAssigneeTitleSuffix, eventSurfaceStyle } from '../colors.ts';
import { addDays, dayHeadingText, eventGlyphsHtml, localDate, startOfWeekOf, timeToMinutes } from '../dates.ts';
import { agendaSegmentKind, eventEndDate } from '../filters-model.ts';
import { chronological, eventTimeText, gridTimeText, timeRangeForEvent } from '../time-text.ts';
import { bandClasses, bandContinuationHtml, bandSpokenWhen, isBandEvent, multiDayPositionText } from '../bands.ts';
import { findScheduleEntryByKey, navigateToWasteOccurrence, openScheduleEntryDetailModal, renderScheduleChip, renderWasteChip, scheduleBlockTimeRange, scheduleHasTimes, scheduleIsFullDayShift } from '../overlays.ts';
import { dayGroup, dayGroupIsEmpty, eventForChip, holidayLabelHtml, holidayTitleText, occurrenceAttr, renderTaskChip } from '../day-items.ts';
import { openTaskFromCalendar } from '../data.ts';
import { openEventModal } from '../event-form.ts';
import { eventBlockAttrs, openEventDetail } from '../detail.ts';
import { switchToDayView } from '../period-title.ts';
import { focusFirstDayEntry } from './month-keys.ts';

/** The sort key of what has no time of its own: it stands above the timed entries. */
const UNTIMED = { start: -1, end: -1 };

/** One event as a chip of its day: start time and title, no place on a time axis. */
function eventHtml(ev: CalendarEvent, date: string): string {
  const kind = agendaSegmentKind(ev, date);
  const band = isBandEvent(ev) ? multiDayPositionText(ev, date) : '';
  const edges = band
    ? { continuesBefore: localDate(ev.start_datetime) < date, continuesAfter: eventEndDate(ev) > date }
    : null;
  // The last day of a timed span says "until", every other timed day its start.
  let time = '';
  if (kind === 'end') time = gridTimeText(ev, date);
  else if (kind === 'start' || kind === 'single') time = clockText(ev.start_datetime, { suffix: false });
  const spoken = band
    ? [bandSpokenWhen(ev, { continued: edges!.continuesBefore }), band].filter(Boolean).join(', ')
    : kind === 'all-day' ? t('calendar.allDay') : eventTimeText(ev, date);
  const title = [ev.title, time].filter(Boolean).map((part) => esc(part)).join(' · ') + chipAssigneeTitleSuffix(ev);
  return `
    <div class="${edges ? bandClasses('cal-block__event', edges) : 'cal-block__event'}" data-id="${ev.id}"
         style="${eventSurfaceStyle(ev)}"${eventBlockAttrs(ev, spoken, date)}${occurrenceAttr(ev)} title="${title}">
      ${edges?.continuesBefore ? bandContinuationHtml('before') : ''}${eventGlyphsHtml(ev)}<span class="cal-block__text">${time ? `<span class="cal-block__time">${esc(time)}</span> ` : ''}<span class="cal-block__title">${esc(ev.title)}</span></span>${chipAssigneeStack(ev, { size: 14, maxVisible: 2 })}${edges?.continuesAfter ? bandContinuationHtml('after') : ''}
    </div>`;
}

/** Everything that stands on a day, filtered as every view filters it: untimed first, then by the clock. */
function entriesHtml(date: string): string {
  const group = dayGroup(date);
  if (dayGroupIsEmpty(group)) return `<span class="sr-only">${esc(t('calendar.agendaDayEmpty'))}</span>`;
  const { holidays, schedule, waste, events, tasks } = group;
  return chronological([
    ...holidays.map((h) => ({ range: UNTIMED, html: () => `<div class="allday-holiday" style="--holi-color:${esc(h.color)};--holi-ink:${esc(getReadableTextColor(h.color))}" title="${esc(holidayTitleText(h))}">${holidayLabelHtml(h)}</div>` })),
    ...schedule.map((entry) => ({
      range: scheduleHasTimes(entry) && !scheduleIsFullDayShift(entry) ? scheduleBlockTimeRange(entry, date) : UNTIMED,
      html: () => renderScheduleChip(entry, 'allday-holiday', { clickable: true }),
    })),
    ...waste.map((occ) => ({ range: UNTIMED, html: () => renderWasteChip(occ, { interactive: true }) })),
    ...events.map((ev) => {
      const kind = agendaSegmentKind(ev, date);
      return { range: kind === 'all-day' || kind === 'middle' ? UNTIMED : timeRangeForEvent(ev, date), html: () => eventHtml(ev, date) };
    }),
    ...tasks.map((task) => {
      const at = task.due_time ? timeToMinutes(task.due_time) : null;
      return { range: at == null ? UNTIMED : { start: at, end: at }, html: () => renderTaskChip(task) };
    }),
  ]);
}

function blockHtml(date: string): string {
  const d = new Date(date + 'T00:00:00');
  const spokenDay = dayHeadingText(date, { long: true });
  const isToday = date === state.today;
  return `
    <div class="cal-block" data-date="${date}" role="group" aria-label="${esc(spokenDay)}"${isToday ? ' aria-current="date"' : ''}>
      <div class="cal-block__head">
        <h2 class="cal-block__heading">
          <button type="button" class="cal-block__day" data-block-open="${date}" aria-label="${esc(t('calendar.monthOpenDay', { date: spokenDay }))}">
            <span class="week-view__day-name">${esc(DAY_NAMES_SHORT()[d.getDay()])}</span><span class="week-view__day-num${isToday ? ' week-view__day-num--today' : ''}">${d.getDate()}</span>
          </button>
        </h2>
        ${readOnly() ? '' : `
        <button type="button" class="cal-block__add" data-block-add="${date}" aria-label="${esc(`${t('calendar.newEvent')}, ${spokenDay}`)}">
          <i data-lucide="plus" class="icon-sm" aria-hidden="true"></i>
        </button>`}
      </div>
      <div class="cal-block__entries">${entriesHtml(date)}</div>
      <button type="button" class="cal-block__more" data-block-more="${date}" hidden></button>
    </div>`;
}

/**
 * Show as many entries of a block as fit whole, and say how many are left.
 *
 * Self-contained on purpose: test:calendar-people-browser runs exactly this
 * function against the real style sheets.
 */
export function fitDayBlock(block: Element, moreLabel: (count: number) => { text: string; label: string }): void {
  const list = block.querySelector<HTMLElement>('.cal-block__entries');
  const more = block.querySelector<HTMLElement>('.cal-block__more');
  if (!list || !more) return;
  // Scrolled by script (a deep link, focus), the clipped list would measure askew.
  list.scrollTop = 0;
  const entries = [...list.children] as HTMLElement[];
  for (const entry of entries) entry.hidden = false;
  more.hidden = true;
  // Not laid out (a panel outside the document): nothing to measure.
  if (!list.clientHeight || list.scrollHeight <= list.clientHeight) return;
  // The control takes its own height first, the entries get what is left.
  more.hidden = false;
  more.textContent = moreLabel(entries.length).text;
  const limit = list.getBoundingClientRect().top + list.clientHeight + 0.5;
  const over = entries.filter((entry) => entry.getBoundingClientRect().bottom > limit);
  for (const entry of over) entry.hidden = true;
  if (!over.length) { more.hidden = true; return; }
  const { text, label } = moreLabel(over.length);
  more.textContent = text;
  more.setAttribute('aria-label', label);
}

export function fitDayBlocks(root: Element): void {
  for (const block of root.querySelectorAll<HTMLElement>('.cal-block')) {
    const date = block.dataset.date!;
    fitDayBlock(block, (count) => {
      const text = t('calendar.moreEvents', { count });
      return { text, label: `${text}, ${t('calendar.monthOpenDay', { date: dayHeadingText(date, { long: true }) })}` };
    });
  }
}

function openDay(date: string, fromKeyboard: boolean) {
  const opened = switchToDayView(date);
  if (fromKeyboard) opened.then(focusFirstDayEntry);
}

function onBlocksClick(e: MouseEvent) {
  const target = e.target as Element;
  const hit = (selector: string) => target.closest<HTMLElement>(selector);
  const day = hit('[data-block-open], [data-block-more]');
  if (day) return openDay(day.dataset.blockOpen ?? day.dataset.blockMore!, e.detail === 0);
  const add = hit('[data-block-add]');
  if (add) return openEventModal({ mode: 'create', date: add.dataset.blockAdd! });
  const task = hit('.cal-task-chip');
  if (task) return openTaskFromCalendar(task.dataset.taskId!);
  const waste = hit('.waste-occurrence-chip');
  if (waste) return navigateToWasteOccurrence(waste.dataset.deepLink!);
  const shift = hit('.schedule-entry');
  if (shift) {
    const entry = findScheduleEntryByKey(shift.dataset.scheduleKey!);
    if (entry) openScheduleEntryDetailModal(entry);
    return;
  }
  const chip = hit('.cal-block__event');
  const ev = chip && eventForChip(chip);
  if (ev) openEventDetail(ev, chip);
}

export function renderBlocksView(container: HTMLElement) {
  const first = startOfWeekOf(state.cursor!);
  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', `
    <div class="cal-blocks page-scrollport" data-scroll-port="calendar-blocks">
      <div class="cal-blocks__grid">${Array.from({ length: 7 }, (_, i) => blockHtml(addDays(first, i))).join('')}
      </div>
    </div>
  `);

  const root = container.querySelector<HTMLElement>('.cal-blocks')!;
  root.addEventListener('click', onBlocksClick);
  // Entries are divs with role="button"; the real buttons click by themselves.
  root.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement;
    if ((e.key !== 'Enter' && e.key !== ' ') || !target.matches?.('[role="button"]')) return;
    e.preventDefault();
    target.click();
  });
  // As in the time grid, a double click on free space creates on that day.
  root.addEventListener('dblclick', (e) => {
    const target = e.target as Element;
    if (readOnly() || target.closest('button, [role="button"]')) return;
    const block = target.closest<HTMLElement>('.cal-block');
    if (block) openEventModal({ mode: 'create', date: block.dataset.date! });
  });

  // Icons take room, so they come before the measuring.
  if (window.lucide) lucide.createIcons({ el: container });
  // A swipe draws the neighbour week into a detached panel: the live observer stays.
  if (!container.isConnected) return;
  // At once, not in the observer: a deep link asks right after drawing which entries stand here.
  fitDayBlocks(root);
  if (typeof ResizeObserver !== 'function') return;
  calState._blocksResizeObserver?.disconnect();
  calState._blocksResizeObserver = new ResizeObserver(() => fitDayBlocks(root));
  // The blocks get their size from the grid, so fitting them cannot resize them again.
  for (const block of root.querySelectorAll('.cal-block')) calState._blocksResizeObserver.observe(block);
}
