// Woche: on a phone the days run down and the people across, on a wide page the people run down and the days across.
// A cell carries the word and the time; a tap opens the day of this person.
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { dateRangeText, dateText, dayNumberText } from '/utils/date-format.ts';
import { addLocalDays, todayKey, parseLocalDateKey, isWeekendKey } from '/shared/date.ts';
import { rowMeta } from '/utils/schedule-today.ts';
import { shortClockText } from '/utils/date-format.ts';
import { isCancelled } from '/utils/schedule-plan.ts';
import { formatHours, tally, weekdayShortByIndex } from './shared.ts';
import { personDay, splitFree, type PersonDay } from './model.ts';
import { colorStyle, dayText, daySummary, disc, entryWord, freeLineHtml, holidayChip, holidayChips, personName, shortWord, timeText, freeAfterText, wordHtml, breakable, syllables } from './parts.ts';
import { ui, shownIds, weekDaysOf } from './view-state.ts';

export function weekCellHtml(day: PersonDay, { wide = false, dense = false, tabbable = false, row = 0, col = 0 }: { wide?: boolean; dense?: boolean; tabbable?: boolean; row?: number; col?: number } = {}) {
  const info = daySummary(day);
  const lines: string[] = [];
  // Changes of the day in words; a day with everything cancelled already says so as its time.
  const { cancelled, changed } = info.changes;
  // A close column has no room for the words: the sign of the change and the number, the words for a screen reader.
  const change = (sign: string, count: number, text: string) => (dense
    ? `<span class="sv-cell__change"><i data-lucide="${sign}" class="sv-month__sign" aria-hidden="true"></i><span aria-hidden="true">${esc(String(count))}</span><span class="sr-only">${esc(text)}</span></span>`
    : `<span class="sv-cell__change">${esc(text)}</span>`);
  if (cancelled && !info.cancelled) lines.push(change('ban', cancelled, t('schedule.plans.cancelledCount', { count: cancelled })));
  if (changed) lines.push(change('repeat', changed, t('schedule.lesson.changedCount', { count: changed })));
  for (const entry of info.more) {
    const cancelledClass = isCancelled(entry) ? ' is-cancelled' : '';
    // The wide cell has room for the name in full, the time below it.
    lines.push(wide
      ? `<span class="sv-cell__more sv-cell__more--wide${cancelledClass}"><span class="sv-cell__more-name">${esc(breakable(entryWord(entry)))}</span><span>${esc(timeText(entry))}</span></span>`
      : `<span class="sv-cell__more${cancelledClass}">+ ${wordHtml(breakable(entryWord(entry)), shortWord(entry))}</span>`);
  }
  // What is left of the night before: on a free day from when on the person is free, on the wide cell also beside an entry.
  if (!info.first || wide) {
    for (const entry of info.cont) {
      const time = shortClockText(entry.shift_type!.end_time, { suffix: true });
      // A phone says it as its month does: "ab 6 frei".
      const text = wide ? t(info.first ? 'schedule.views.nightBefore' : 'schedule.views.fromTime', { time }) : freeAfterText(entry);
      lines.push(`<span class="sv-cell__cont">${esc(text)}</span>`);
    }
  }
  const label = `${personName(day.userId)}, ${dateText(day.dateKey, { weekday: true })}: ${dayText(day)}`;
  // The lessons of a block by their subjects, a cancelled one struck through.
  const meta = !wide || !info.first ? '' : info.lines
    ? info.lines.map((entry) => (isCancelled(entry) ? `<s>${esc(entryWord(entry, true))}</s>` : esc(entryWord(entry, true)))).join(', ')
    : esc([rowMeta(info.first, false), info.first.note].filter(Boolean).join(' \u00b7 '));
  const body = info.first
    ? wordHtml(breakable(info.word), dense && info.first ? info.short || breakable(shortWord(info.first)) : info.short, 'sv-cell__word')
      + (info.time ? `<span class="sv-cell__time">${esc(info.time)}</span>` : '')
      + (meta ? `<span class="sv-cell__meta">${meta}</span>` : '')
    // "ab 6 frei" below is the whole answer of a phone's cell.
    : (!wide && info.cont.length ? '' : `<span class="sv-cell__free">${esc(t('schedule.views.free'))}</span>`);
  const classes = info.first ? `sv-cell sv-shift${info.plan ? ' sv-shift--plan' : ''}${info.cancelled ? ' is-cancelled' : ''}` : 'sv-cell sv-cell--free';
  return `<button type="button" class="${classes}"${info.first ? colorStyle(info.type) : ''} data-action="sv-open" data-user="${day.userId}" data-date="${day.dateKey}" data-row="${row}" data-col="${col}" tabindex="${tabbable ? '0' : '-1'}" aria-label="${esc(label)}">${body}${lines.join('')}</button>`;
}

function dayHead(dateKey: string, tag: 'th', scope: 'row' | 'col', chips = true) {
  const date = parseLocalDateKey(dateKey);
  const today = dateKey === todayKey();
  return `<${tag} scope="${scope}" class="sv-daycell${isWeekendKey(dateKey) ? ' is-weekend' : ''}${today ? ' is-today' : ''}${dateKey === ui.date ? ' is-selected' : ''}">`
    + `<button type="button" class="sv-dayhead" data-action="sv-day-head" data-date="${dateKey}" aria-label="${esc(dateText(dateKey, { weekday: true }))}">`
    + `<span class="sv-dayhead__name">${esc(weekdayShortByIndex(date.getDay()))}</span><span class="sv-dayhead__num">${esc(dayNumberText(date.getDate()))}</span></button>`
    + `${chips ? holidayChips(dateKey, ui.holidays) : ''}</${tag}>`;
}

/** The planned hours of the shown week, extra shifts included; nothing without a timed shift. */
function weekHours(userId: number) {
  const days = weekDaysOf(ui.date);
  const entries = days.flatMap((dateKey) => personDay(ui.index, dateKey, userId).rows.filter((item) => !item.cont).map((item) => item.entry));
  const { minutes } = tally(entries);
  if (!minutes) return '';
  const hours = formatHours(minutes);
  const label = t('schedule.views.weekHours', { range: dateRangeText(days[0], days[days.length - 1]), hours });
  return `<span class="sv-person__hours" title="${esc(label)}"><span aria-hidden="true">${esc(hours)}</span><span class="sr-only">${esc(label)}</span></span>`;
}

const personHead = (id: number, scope: 'row' | 'col', narrow = false) =>
  `<th scope="${scope}" class="sv-person"><span class="sv-person__in">${disc(id, 24)}<span class="sv-person__text"><span class="sv-person__name">${esc(narrow ? syllables(personName(id)) : personName(id))}</span>${weekHours(id)}</span></span></th>`;

/** The holidays of the week as bars over their days, the longer ones first: a public holiday inside them gets a row of its own. */
function holidayBars(days: string[]) {
  const rows: { from: number; to: number; holiday: any }[][] = [];
  const spans = ui.holidays
    .filter((holiday: any) => holiday.start_date <= days[days.length - 1] && holiday.end_date >= days[0])
    .map((holiday: any) => ({ holiday, from: days.findIndex((day) => day >= holiday.start_date), to: days.filter((day) => day <= holiday.end_date).length - 1 }))
    .sort((a, b) => (b.to - b.from) - (a.to - a.from) || a.from - b.from);
  for (const span of spans) {
    const row = rows.find((taken) => taken.every((other) => span.to < other.from || span.from > other.to));
    if (row) row.push(span);
    else rows.push([span]);
  }
  return rows.map((row) => {
    let cells = '';
    for (let i = 0; i < days.length; i += 1) {
      const span = row.find((item) => item.from === i);
      if (!span) { cells += '<td></td>'; continue; }
      cells += `<td colspan="${span.to - span.from + 1}"><span class="sv-holidays">${holidayChip(span.holiday)}</span></td>`;
      i = span.to;
    }
    return `<tr class="sv-week__bars"><td></td>${cells}</tr>`;
  }).join('');
}

export function renderWeek(wide: boolean) {
  const days = weekDaysOf(ui.date);
  // People with nothing all week stand in one line: above the table on a phone, below it on a wide page.
  const { busy: ids, free } = splitFree(ui.index, shownIds('week'), days);
  const freeLine = freeLineHtml(free, days.includes(todayKey()) ? todayKey() : days[0], { loose: true, ...(wide ? { label: t('schedule.views.weekFree') } : {}) });
  // Everyone free: no table, but the week still says which holidays it is in.
  if (!ids.length) {
    const chips = ui.holidays.filter((holiday: any) => holiday.start_date <= days[6] && holiday.end_date >= days[0]).map(holidayChip).join('');
    return (chips ? `<div class="sv-holidays sv-holidays--week">${chips}</div>` : '') + freeLine;
  }
  const rows = wide ? ids : days;
  const cols = wide ? days : ids;
  // One cell is in the tab order, the arrow keys move between the others: today's first cell, else the first.
  const start = days.includes(todayKey()) ? days.indexOf(todayKey()) : 0;
  // From five people on a phone the columns close up, so that six fit without scrolling.
  const dense = !wide && cols.length >= 5;
  // Three and four keep the usual columns, but their heads may stand stacked (week-close.css).
  const stack = !wide && (cols.length === 3 || cols.length === 4);
  const head = cols.map((col) => (typeof col === 'string' ? dayHead(col, 'th', 'col', false) : personHead(col, 'col', dense || stack))).join('');
  // A phone's day column is too narrow for a holiday's name: it gets a row of its own above the day.
  // It stands once above the first of its days, not above each, so the days stay on the screen.
  const holidayRow = (dateKey: string) => {
    const before = weekDaysOf(ui.date).includes(addLocalDays(dateKey, -1)) ? addLocalDays(dateKey, -1) : '';
    const chips = holidayChips(dateKey, ui.holidays.filter((holiday: any) => !(before && holiday.start_date <= before && holiday.end_date >= before)));
    return chips ? `<tr class="sv-week__holiday"><td colspan="${cols.length + 1}">${chips}</td></tr>` : '';
  };
  const body = rows.map((row, r) => {
    const cells = cols.map((col, c) => {
      const dateKey = typeof row === 'string' ? row : String(col);
      const userId = typeof row === 'string' ? Number(col) : row;
      const tabbable = wide ? r === 0 && c === start : r === start && c === 0;
      return `<td${isWeekendKey(dateKey) ? ' class="is-weekend"' : ''}>${weekCellHtml(personDay(ui.index, dateKey, userId), { wide, dense, tabbable, row: r, col: c })}</td>`;
    }).join('');
    if (typeof row !== 'string') return `<tr>${personHead(row, 'row')}${cells}</tr>`;
    return `${holidayRow(row)}<tr>${dayHead(row, 'th', 'row', false)}${cells}</tr>`;
  }).join('');
  return `${wide ? '' : freeLine}<div class="sv-weekwrap${dense ? ' sv-weekwrap--dense' : ''}" tabindex="-1"><table class="sv-week sv-week--${wide ? 'people' : 'days'}${dense ? ' sv-week--dense' : ''}${stack ? ' sv-week--stack' : ''}" style="--sv-cols:${cols.length}" data-grid>`
    + `<caption class="sr-only">${esc(t('schedule.views.week'))}</caption>`
    + `<thead><tr><td class="sv-week__corner"></td>${head}</tr>${wide ? holidayBars(days) : ''}</thead><tbody>${body}</tbody></table></div>${wide ? freeLine : ''}`;
}
