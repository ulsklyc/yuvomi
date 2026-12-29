/**
 * The People view: one week, days as rows, a column per household member and one
 * for the whole family (#1062).
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { getReadableTextColor } from '/utils/color.ts';
import { clockText } from '/utils/date-format.ts';
import { renderAvatarStack } from '/components/user-multi-select.ts';
import { state } from '../state.ts';
import type { CalendarEvent } from '../state.ts';
import { DAY_NAMES_SHORT, UNASSIGNED, readOnly } from '../constants.ts';
import { eventSurfaceStyle } from '../colors.ts';
import { addDays, dayHeadingText, eventGlyphsHtml, startOfWeekOf, timeToMinutes } from '../dates.ts';
import { agendaSegmentKind, isBirthday, showsPerson } from '../filters-model.ts';
import { eventTimeText, gridTimeText, timeRangeForEvent } from '../time-text.ts';
import { findScheduleEntryByKey, navigateToWasteOccurrence, openScheduleEntryDetailModal, renderScheduleChip, renderWasteChip, scheduleBlockTimeRange, scheduleHasTimes, scheduleIsFullDayShift, scheduleOwnerName } from '../overlays.ts';
import { dayGroup, eventForChip, holidayLabelHtml, holidayTitleText, occurrenceAttr, renderTaskChip } from '../day-items.ts';
import type { DayGroup } from '../day-items.ts';
import { openTaskFromCalendar } from '../data.ts';
import { openEventModal } from '../event-form.ts';
import { eventBlockAttrs, openEventDetail } from '../detail.ts';
import { switchToDayView } from '../period-title.ts';
import { focusFirstDayEntry } from './month-keys.ts';

/** A cell shows so many lines; the rest stands behind "+n more". */
const MAX_LINES = 5;

/** Where the grid was scrolled to: a redraw of the same week (after a save) stays there. */
const place = { week: '', left: 0, top: 0 };

/** A column: a person, or `UNASSIGNED` for the whole family. */
interface Column {
  id: number | typeof UNASSIGNED;
  name: string;
  color?: string | null;
  avatar_data?: string | null;
  /** Household members and the family column can be picked in the event form. */
  canAdd: boolean;
}

/** One line of a cell, with the minute it sorts by (-1: no time of its own). */
interface Line {
  start: number;
  end: number;
  html: () => string;
}

/**
 * The columns: the family first, then the members, as the person filter and
 * "assigned to me" choose them. Somebody who is assigned or has a shift but is no member gets a
 * column too, otherwise their entries would stand nowhere.
 */
function columnsFor(days: DayGroup[]): Column[] {
  const people = new Map<number, Column>(state.users.map((u) => [u.id, { id: u.id, name: u.display_name, color: u.avatar_color ?? u.color, avatar_data: u.avatar_data, canAdd: true }]));
  for (const { events, tasks } of days) {
    for (const item of [...events, ...tasks]) {
      for (const u of item.assigned_users ?? []) {
        if (!people.has(u.id)) people.set(u.id, { id: u.id, name: u.display_name, color: u.color, avatar_data: u.avatar_data, canAdd: false });
      }
    }
  }
  // Household staff has shifts but is no member.
  for (const entry of days.flatMap((day) => day.schedule)) {
    const id = entry.user_id;
    if (id == null || people.has(id)) continue;
    const owner = state.userDirectory?.find((u) => u.id === id);
    people.set(id, { id, name: scheduleOwnerName(entry), color: owner?.avatar_color ?? owner?.color, avatar_data: owner?.avatar_data, canAdd: false });
  }
  const family: Column = { id: UNASSIGNED, name: t('calendar.wholeFamily'), canAdd: true };
  const members = [...people.values()].filter((c) => showsPerson(c.id));
  return showsPerson(UNASSIGNED) || !members.length ? [family, ...members] : members;
}

// A shared event is drawn once per person: column and day name the copy, so focus can return to it (#3875).
function eventLine(ev: CalendarEvent, date: string, column: number | string | null = null): Line {
  const kind = agendaSegmentKind(ev, date);
  // The last day of a timed span says "until", every other timed day its start.
  let time = '';
  if (kind === 'end') time = gridTimeText(ev, date);
  else if (kind === 'start' || kind === 'single') time = clockText(ev.start_datetime, { suffix: false });
  const untimed = kind === 'all-day' || kind === 'middle';
  return {
    ...(untimed ? { start: -1, end: -1 } : timeRangeForEvent(ev, date)),
    html: () => `
      <div class="cal-people__event" data-id="${ev.id}"${column === null ? '' : ` data-copy-column="${column}" data-copy-date="${date}"`} style="${eventSurfaceStyle(ev)}"${eventBlockAttrs(ev, untimed ? t('calendar.allDay') : eventTimeText(ev, date), date)}${occurrenceAttr(ev)} title="${esc([time, ev.title].filter(Boolean).join(' '))}">
        ${eventGlyphsHtml(ev)}<span class="cal-people__text">${time ? `<span class="cal-people__time">${esc(time)}</span> ` : ''}<span class="cal-people__title">${esc(ev.title)}</span></span>
      </div>`,
  };
}

/** The lines of one person on one day; the family column holds what has no assignee. */
function linesFor(column: Column, { date, events, tasks, schedule }: DayGroup): Line[] {
  const mine = (item: { assigned_users?: Array<{ id: number }> }) => (column.id === UNASSIGNED
    ? !item.assigned_users?.length
    : (item.assigned_users ?? []).some((u) => u.id === column.id));
  const lines: Line[] = [
    ...schedule.filter((entry) => entry.user_id === column.id).map((entry) => ({
      ...(scheduleHasTimes(entry) && !scheduleIsFullDayShift(entry) ? scheduleBlockTimeRange(entry, date) : { start: -1, end: -1 }),
      html: () => renderScheduleChip(entry, 'allday-holiday', { clickable: true }),
    })),
    // Birthdays go across the row, see acrossHtml().
    ...events.filter((ev) => !isBirthday(ev) && mine(ev)).map((ev) => eventLine(ev, date, column.id)),
    ...tasks.filter(mine).map((task) => {
      const at = task.due_time ? timeToMinutes(task.due_time) : -1;
      return { start: at, end: at, html: () => renderTaskChip(task) };
    }),
  ];
  return lines.sort((a, b) => a.start - b.start || a.end - b.end);
}

/** What belongs to the household and not to a person: holidays, birthdays, waste collections. */
function acrossHtml({ date, holidays, waste, events }: DayGroup): string {
  return [
    ...holidays.map((h) => `<div class="allday-holiday" style="--holi-color:${esc(h.color)};--holi-ink:${esc(getReadableTextColor(h.color))}" title="${esc(holidayTitleText(h))}">${holidayLabelHtml(h)}</div>`),
    ...events.filter((ev) => isBirthday(ev)).map((ev) => eventLine(ev, date).html()),
    ...waste.map((occ) => renderWasteChip(occ, { interactive: true })),
  ].join('');
}

function cellHtml(column: Column, day: DayGroup, mayAdd: boolean): string {
  const { date } = day;
  const lines = linesFor(column, day);
  const rest = lines.length - MAX_LINES;
  const spokenDay = dayHeadingText(date, { long: true });
  const more = rest > 0
    ? `<button type="button" class="cal-people__more" data-people-day="${date}" aria-label="${esc(`${t('calendar.moreEvents', { count: rest })}, ${column.name}, ${spokenDay}`)}">${esc(t('calendar.moreEvents', { count: rest }))}</button>`
    : '';
  const add = mayAdd && column.canAdd
    ? `<button type="button" class="cal-people__add" data-people-add="${date}" data-person="${column.id}" aria-label="${esc(`${t('calendar.newEvent')}, ${column.name}, ${spokenDay}`)}"><i data-lucide="plus" class="icon-sm" aria-hidden="true"></i></button>`
    : '';
  return `<td class="cal-people__cell" data-date="${date}" data-person="${column.id}">${lines.slice(0, MAX_LINES).map((line) => line.html()).join('')}${more || add ? `<div class="cal-people__foot">${more}${add}</div>` : ''}</td>`;
}

function dayRowsHtml(columns: Column[], day: DayGroup, mayAdd: boolean): string {
  const { date } = day;
  const d = new Date(date + 'T00:00:00');
  const isToday = date === state.today;
  const across = acrossHtml(day);
  const head = `
    <th scope="${across ? 'rowgroup' : 'row'}" class="cal-people__date"${across ? ' rowspan="2"' : ''}${isToday ? ' aria-current="date"' : ''}>
      <button type="button" class="cal-people__day-open" data-people-day="${date}" aria-label="${esc(t('calendar.monthOpenDay', { date: dayHeadingText(date, { long: true }) }))}">
        <span class="week-view__day-name">${esc(DAY_NAMES_SHORT()[d.getDay()])}</span><span class="week-view__day-num${isToday ? ' week-view__day-num--today' : ''}">${d.getDate()}</span>
      </button>
    </th>`;
  const cells = columns.map((column) => cellHtml(column, day, mayAdd)).join('');
  return `<tbody class="cal-people__day" data-date="${date}">${across
    ? `<tr>${head}<td class="cal-people__across" colspan="${columns.length}" data-date="${date}">${across}</td></tr><tr>${cells}</tr>`
    : `<tr>${head}${cells}</tr>`}</tbody>`;
}

function columnHeadHtml(column: Column): string {
  const avatar = column.id === UNASSIGNED
    ? '<i data-lucide="users" class="icon-sm" aria-hidden="true"></i>'
    : `<span aria-hidden="true">${renderAvatarStack([{ display_name: column.name, color: column.color, avatar_data: column.avatar_data }], { size: 24 })}</span>`;
  return `<th scope="col" class="cal-people__person" data-person="${column.id}"><span class="cal-people__who">${avatar}<span class="cal-people__name">${esc(column.name)}</span></span></th>`;
}

function onPeopleClick(e: MouseEvent) {
  const hit = (selector: string) => (e.target as Element).closest<HTMLElement>(selector);
  const day = hit('[data-people-day]');
  if (day) {
    const opened = switchToDayView(day.dataset.peopleDay!);
    // From the keyboard (detail 0) the focus follows into the day.
    if (e.detail === 0) opened.then(focusFirstDayEntry);
    return;
  }
  const add = hit('[data-people-add]');
  if (add) {
    const { person } = add.dataset;
    return openEventModal({ mode: 'create', date: add.dataset.peopleAdd!, assign: person === UNASSIGNED ? [] : [Number(person)] });
  }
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
  const chip = hit('.cal-people__event');
  const ev = chip && eventForChip(chip);
  if (ev) openEventDetail(ev, chip);
}

export function renderPeopleView(container: HTMLElement) {
  const first = startOfWeekOf(state.cursor!);
  const days = Array.from({ length: 7 }, (_, i) => dayGroup(addDays(first, i)));
  const columns = columnsFor(days);
  const mayAdd = !readOnly();
  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', `
    <div class="cal-people page-scrollport" data-scroll-port="calendar-people" role="region" tabindex="0" aria-label="${esc(t('calendar.viewPeople'))}">
      <table class="cal-people__table" style="--cal-people-cols:${columns.length}">
        <caption class="sr-only">${esc(t('calendar.viewPeople'))}</caption>
        <thead><tr><th scope="col" class="cal-people__corner"><span class="sr-only">${esc(t('calendar.viewDay'))}</span></th>${columns.map(columnHeadHtml).join('')}</tr></thead>
        ${days.map((day) => dayRowsHtml(columns, day, mayAdd)).join('')}
      </table>
    </div>
  `);

  const root = container.querySelector<HTMLElement>('.cal-people')!;
  if (place.week === first) root.scrollTo(place.left, place.top);
  else Object.assign(place, { week: first, left: 0, top: 0 });
  root.addEventListener('scroll', () => Object.assign(place, { left: root.scrollLeft, top: root.scrollTop }), { passive: true });
  root.addEventListener('click', onPeopleClick);
  // Entries are divs with role="button"; the real buttons click by themselves.
  root.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement;
    if ((e.key !== 'Enter' && e.key !== ' ') || !target.matches?.('[role="button"]')) return;
    e.preventDefault();
    target.click();
  });
}
