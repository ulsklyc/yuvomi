// Monat: the calendar and, below it (wide: in the right-hand column), the chosen day for everyone shown.
// One person: tinted cells with a word. Several: a bar a person on the phone, every entry named on a wide page.
import { t, formatMonthYear } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { dateRangeText, dateText, dayNumberText } from '/utils/date-format.ts';
import { todayKey, parseLocalDateKey, weekdayOrder, isWeekendKey } from '/shared/date.ts';
import { changeCounts } from '/utils/schedule-plan.ts';
import { weekdayShortByIndex } from './shared.ts';
import { personDay, type PersonDay } from './model.ts';
import { breakable, colorStyle, dayText, daySummary, disc, freeAfterText, holidayColor, holidayName, holidaysOn, personName, wordHtml } from './parts.ts';
import { ui, people, shownIds, monthGridOf, weekStart } from './view-state.ts';
import { dayCardHtml, dayHeading } from './view-day.ts';
import { hasRotation } from './day-sheet.ts';

const CHIPS_MAX = 4;

/** A sign by its shape, not its colour: something is cancelled, something takes place differently. */
function changeSigns(day: PersonDay) {
  const { cancelled, changed } = changeCounts(day.main);
  const sign = (icon: string) => `<i data-lucide="${icon}" class="sv-month__sign" aria-hidden="true"></i>`;
  return (cancelled ? sign('ban') : '') + (changed ? sign('repeat') : '');
}

function singleBody(day: PersonDay) {
  const info = daySummary(day);
  if (!info.first) return info.cont.length ? `<span class="sv-month__cont">${esc(freeAfterText(info.cont[0]))}</span>` : '';
  const more = info.more.length;
  const signs = changeSigns(day);
  return wordHtml(breakable(info.word), info.short, 'sv-month__word') + (more ? `<span class="sv-month__more">+${more}</span>` : '')
    + (signs ? `<span class="sv-month__signs">${signs}</span>` : '');
}

function barsBody(days: PersonDay[]) {
  const signs = days.map(changeSigns).join('');
  return `<span class="sv-month__bars" aria-hidden="true">${days.map((day) => {
    const type = daySummary(day).type;
    return type ? `<span class="sv-mark"${colorStyle(type)}></span>` : '<span class="sv-mark sv-mark--free"></span>';
  }).join('')}</span>`
    // One sign of each kind for the whole cell: whose it is stands in the day below.
    + (signs ? `<span class="sv-month__signs" aria-hidden="true">${[...new Set(signs.match(/<i [^>]*><\/i>/g))].join('')}</span>` : '');
}

function chipsBody(days: PersonDay[]) {
  const busy = days.filter((day) => daySummary(day).first);
  const chips = busy.slice(0, CHIPS_MAX).map((day) => {
    const info = daySummary(day);
    return `<span class="sv-chip sv-shift${info.plan ? ' sv-shift--plan' : ''}${info.cancelled ? ' is-cancelled' : ''}"${colorStyle(info.type)}>${disc(day.userId, 16)}${wordHtml(info.word, info.short)}${changeSigns(day)}</span>`;
  }).join('');
  return `<span class="sv-month__chips" aria-hidden="true">${chips}${busy.length > CHIPS_MAX ? `<span class="sv-month__more">+${busy.length - CHIPS_MAX}</span>` : ''}</span>`;
}

export function monthCellHtml(dateKey: string, ids: number[], { wide = false, month = ui.date.slice(0, 7) }: { wide?: boolean; month?: string } = {}) {
  const days = ids.map((id) => personDay(ui.index, dateKey, id));
  const outside = dateKey.slice(0, 7) !== month;
  const single = ids.length === 1;
  const info = single ? daySummary(days[0]) : null;
  const holidays = holidaysOn(dateKey, ui.holidays);
  const classes = ['sv-month__day'];
  if (outside) classes.push('is-outside');
  if (isWeekendKey(dateKey)) classes.push('is-weekend');
  if (dateKey === todayKey()) classes.push('is-today');
  if (dateKey === ui.date) classes.push('is-selected');
  if (single && info!.first) classes.push('sv-shift', ...(info!.plan ? ['sv-shift--plan'] : []), ...(info!.cancelled ? ['is-cancelled'] : []));
  // With a rotation, a day changed by hand carries a dot; the legend below the month says so.
  const changed = single && !outside && info!.first?.source === 'override' && hasRotation(ids[0]);
  if (changed) classes.push('is-changed');
  const spoken = `${dateText(dateKey, { weekday: true })}: ${changed ? `${t('schedule.views.legendChanged')}. ` : ''}${holidays.length ? `${holidays.map((h) => h.name).join(', ')}. ` : ''}${days.map((day) => `${single ? '' : `${personName(day.userId)} `}${dayText(day)}`).join('; ')}`;
  const body = single ? singleBody(days[0]) : wide ? chipsBody(days) : barsBody(days);
  return `<button type="button" role="gridcell" class="${classes.join(' ')}"${single && info!.first ? colorStyle(info!.type) : ''} data-action="sv-month-day" data-date="${dateKey}" tabindex="${dateKey === ui.date ? '0' : '-1'}" aria-selected="${dateKey === ui.date}" aria-label="${esc(spoken)}"${dateKey === todayKey() ? ' aria-current="date"' : ''}>`
    + `<span class="sv-month__num" aria-hidden="true">${esc(dayNumberText(parseLocalDateKey(dateKey).getDate()))}</span>`
    + holidays.slice(0, 1).map((h) => `<span class="sv-month__holiday"${colorStyle({ color: h.color } as any).replace('--shift-color', '--holi-color')} aria-hidden="true" title="${esc(h.name)}">${wide ? esc(h.name) : ''}</span>`).join('')
    + `<span class="sv-month__body" aria-hidden="true">${body}</span></button>`;
}

function monthGridHtml(wide: boolean) {
  const ids = shownIds('month');
  const month = ui.date.slice(0, 7);
  const [year, number] = month.split('-').map(Number);
  const days = monthGridOf(ui.date);
  const head = weekdayOrder(weekStart()).map((index) => `<span role="columnheader" class="sv-month__weekday">${esc(weekdayShortByIndex(index))}</span>`).join('');
  let weeks = '';
  for (let i = 0; i < days.length; i += 7) {
    weeks += `<div class="sv-month__week" role="row">${days.slice(i, i + 7).map((dateKey) => monthCellHtml(dateKey, ids, { wide, month })).join('')}</div>`;
  }
  return `<div class="sv-month${ids.length === 1 ? ' sv-month--single' : ''}" role="grid" aria-label="${esc(formatMonthYear(year, number))}" data-grid>`
    + `<div class="sv-month__week sv-month__week--head" role="row">${head}</div>${weeks}</div>`
    // A phone's cell marks a holiday with a line only: below the grid it gets its name and dates.
    + (wide ? '' : holidayLegendHtml(days))
    + (ids.length === 1 && hasRotation(ids[0]) ? legendHtml() : '')
    + changeLegendHtml(days.map((dateKey) => changeCounts(ids.flatMap((id) => personDay(ui.index, dateKey, id).main))));
}

function holidayLegendHtml(days: string[]) {
  const shown = ui.holidays.filter((holiday: any) => holiday.start_date <= days[days.length - 1] && holiday.end_date >= days[0]);
  const items = shown.map((holiday: any) => `<span class="sv-legend__item"><span class="sv-legend__key sv-legend__key--holiday" style="--holi-color:${holidayColor(holiday)}" aria-hidden="true"></span>`
    + `${esc(`${holidayName(holiday).shown} ${dateRangeText(holiday.start_date, holiday.end_date)}`)}</span>`).join('');
  return items ? `<p class="sv-legend">${items}</p>` : '';
}

const legendHtml = () => `<p class="sv-legend"><span class="sv-legend__item"><span class="sv-legend__key sv-legend__key--plan" aria-hidden="true"></span>${esc(t('schedule.views.legendRotation'))}</span>`
  + `<span class="sv-legend__item"><span class="sv-legend__key sv-legend__key--changed" aria-hidden="true"></span>${esc(t('schedule.views.legendChanged'))}</span></p>`;

/** What the signs in the cells mean; only for the ones this month shows. */
function changeLegendHtml(counts: { cancelled: number; changed: number }[]) {
  const item = (icon: string, text: string) => `<span class="sv-legend__item"><i data-lucide="${icon}" class="sv-month__sign" aria-hidden="true"></i>${esc(text)}</span>`;
  const items = (counts.some((count) => count.cancelled) ? item('ban', t('schedule.plans.cancelled')) : '')
    + (counts.some((count) => count.changed) ? item('repeat', t('schedule.lesson.substitute') + ' / ' + t('schedule.plans.otherRoom') + ' / ' + t('schedule.lesson.otherTime')) : '');
  return items ? `<p class="sv-legend">${items}</p>` : '';
}

/** The chosen day below the calendar (wide: in the right-hand column). */
export function monthDayHtml() {
  // Everyone, also with a filter on: the chosen person first.
  const shown = shownIds('month');
  const ids = [...shown, ...people().map((person) => Number(person.id)).filter((id) => !shown.includes(id))];
  const keep = shown.length === 1 ? shown[0] : null;
  return `<section class="sv-following" aria-label="${esc(t('schedule.views.chosenDay'))}">${dayHeading(ui.date)}${dayCardHtml(ui.date, ids, { keep })}</section>`;
}

export function renderMonth(wide: boolean) {
  return monthGridHtml(wide) + (wide ? '' : monthDayHtml());
}
