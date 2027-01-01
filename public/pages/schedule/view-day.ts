// Tag: the week strip, the common free time, then the list of the day (with the following days below) or the
// timeline, one column a person. On a wide page both stand side by side (the list in the right-hand column).
import type { ScheduleEntry } from './types.ts';
import type { DayRow } from '/utils/schedule-types.ts';
import { t, formatUnit } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { dateText, dayNumberText, hourAxisText } from '/utils/date-format.ts';
import { addLocalDays, todayKey, parseLocalDateKey } from '/shared/date.ts';
import { rowMeta, overlayLabel, hasClockTimes, clockMinutes, shiftMinutes, MINUTES_PER_DAY } from '/utils/schedule-today.ts';
import { weekdayShortByIndex } from './shared.ts';
import { personDay, commonFree, timelineHours, clockSpan, splitFree, type PersonDay, type Span } from './model.ts';
import {
  colorStyle, dayText, unitsOf, dayTitle, daySummary, disc, entryWord, entryShort, freeLineHtml, minuteText, personName,
  shortDate, syllables, timeText, untilShort, wordHtml,
} from './parts.ts';
import { unitCountText, unitTime } from './units.ts';
import { changeWords, isCancelled } from '/utils/schedule-plan.ts';
import { ui, shownIds, weekDaysOf, nowMinutes, FOLLOWING_DAYS } from './view-state.ts';

const daysOf = (dateKey: string, ids: number[], now: number | null) => ids.map((id) => personDay(ui.index, dateKey, id, { nowMinutes: now }));

// ---------------------------------------------------------------- week strip

function stripHtml() {
  const today = todayKey();
  const ids = shownIds('day');
  const days = weekDaysOf(ui.date).map((dateKey) => {
    const date = parseLocalDateKey(dateKey);
    const persons = daysOf(dateKey, ids, null);
    const marks = persons.map((day) => {
      const type = daySummary(day).type;
      return type ? `<span class="sv-mark"${colorStyle(type)}></span>` : '<span class="sv-mark sv-mark--free"></span>';
    }).join('');
    const spoken = `${dateText(dateKey, { weekday: true })}: ${persons.map((day) => `${personName(day.userId)} ${dayText(day)}`).join('; ')}`;
    return `<button type="button" class="sv-strip__day${dateKey === today ? ' is-today' : ''}${dateKey === ui.date ? ' is-selected' : ''}" data-action="sv-date" data-date="${dateKey}" aria-pressed="${dateKey === ui.date}" aria-label="${esc(spoken)}">`
      + `<span class="sv-strip__name" aria-hidden="true">${esc(weekdayShortByIndex(date.getDay()))}</span><span class="sv-strip__num" aria-hidden="true">${esc(dayNumberText(date.getDate()))}</span>`
      + `<span class="sv-strip__marks" aria-hidden="true">${marks}</span></button>`;
  }).join('');
  return `<div class="sv-strip" role="group" aria-label="${esc(t('schedule.views.weekStrip'))}">${days}</div>`;
}

// ---------------------------------------------------------------- common free time

/** "Alle frei ab ..." for two or more people shown; '' else. */
export function freeHtml(dateKey = ui.date) {
  const ids = shownIds('day');
  if (ids.length < 2 || dateKey < todayKey()) return '';
  const now = dateKey === todayKey() ? nowMinutes() : null;
  const free = commonFree(daysOf(dateKey, ids, now), { nowMinutes: now });
  const text = free.kind === 'allDay' ? t('schedule.views.freeAllDay')
    : free.kind === 'never' ? t('schedule.views.neverFree')
      : free.kind === 'from' ? t('schedule.views.freeFrom', { time: minuteText(free.from) })
        : t('schedule.views.freeBetween', { from: minuteText(free.from, { suffix: false }), to: minuteText(free.to) });
  return `<p class="sv-free${free.kind === 'never' ? ' sv-free--none' : ''}">${esc(text)}</p>`;
}

// ---------------------------------------------------------------- list

function durationText(minutes: number) {
  return minutes >= 60 ? formatUnit(Math.floor(minutes / 60), 'hour', { unitDisplay: 'short' }) : formatUnit(Math.max(1, minutes), 'minute', { unitDisplay: 'short' });
}

/** "läuft, noch 2 Std", "in 3 Std", "fertig": the state of a row of today against the clock. */
function stateText(row: DayRow | undefined, now: number | null) {
  if (!row || now === null) return { kind: '', text: '' };
  const type = row.entry.shift_type;
  if (row.state === 'now' && hasClockTimes(type)) {
    const end = row.cont ? clockMinutes(type.end_time) : clockMinutes(type.start_time) + shiftMinutes(type);
    return { kind: 'now', text: t('schedule.views.running', { time: durationText(end - now) }) };
  }
  if (row.state === 'next' && hasClockTimes(type)) return { kind: 'next', text: t('schedule.views.inTime', { time: durationText(clockMinutes(type.start_time) - now) }) };
  if (row.state === 'past') return { kind: 'done', text: t('schedule.views.done') };
  return { kind: '', text: '' };
}

function barHtml(day: PersonDay, now: number | null) {
  const segments = day.rows.map((row) => {
    const span = clockSpan(row.entry, row.cont);
    if (!span) return '';
    return `<span class="sv-bar__seg"${segStyle(row.entry, span)}></span>`;
  }).join('');
  // An all-day entry has no place on the clock: no empty bar.
  if (!segments) return '';
  const marker = now === null ? '' : `<span class="sv-bar__now" style="inset-inline-start:${pct(now)}"></span>`;
  return `<span class="sv-bar" aria-hidden="true">${segments}${marker}</span>`;
}

const lessonAttr = (entry: ScheduleEntry) => (entry.source === 'plan' ? ` data-lesson="${entry.plan_item_id}"` : '');

const pct = (minutes: number) => `${((minutes / MINUTES_PER_DAY) * 100).toFixed(2)}%`;
const segStyle = (entry: ScheduleEntry, [start, end]: Span) => `${colorStyle(entry.shift_type).replace(/"$/, '')};inset-inline-start:${pct(start)};inline-size:${pct(end - start)}"`;

function extraLine(entry: ScheduleEntry, cont: boolean) {
  const off = isCancelled(entry);
  const meta = [...(off ? changeWords(entry) : []), rowMeta(entry, false), entry.note].filter(Boolean).join(' \u00b7 ');
  return `<span class="sv-line${off ? ' is-cancelled' : ''}"><span class="sv-dot"${colorStyle(entry.shift_type)} aria-hidden="true"></span>`
    + `<span class="sv-line__name">${esc(entry.shift_type?.name ?? '')}${meta ? ` <span class="sv-line__meta">${esc(meta)}</span>` : ''}</span>`
    + `<span class="sv-line__time">${esc(cont ? untilShort(entry) : timeText(entry))}</span></span>`;
}

function lessonLine(row: DayRow) {
  const entry = row.entry;
  const meta = [...changeWords(entry), rowMeta(entry, true), entry.note].filter(Boolean).join(' \u00b7 ');
  // A tap on the line opens this lesson; the row around it opens the day.
  return `<span class="sv-lesson${row.state === 'now' ? ' is-now' : ''}${isCancelled(entry) ? ' is-cancelled' : ''}" data-action="sv-open" data-user="${entry.user_id}" data-date="${entry.date_key}"${lessonAttr(entry)}><span class="sv-lesson__time">${esc(hasClockTimes(entry.shift_type) ? minuteText(clockMinutes(entry.shift_type.start_time), { suffix: false }) : '')}</span>`
    + `<span class="sv-dot"${colorStyle(entry.shift_type)} aria-hidden="true"></span>`
    + `<span class="sv-lesson__name">${esc(entryWord(entry, true))}</span><span class="sv-lesson__meta">${esc(meta)}</span></span>`;
}

/**
 * One person in a list: the word, the person, the time, today's state and the time bar; a day with several entries
 * lists them as lines, further entries stand on their own line. The whole row opens the day of this person.
 */
export function personRowHtml(day: PersonDay, { now = null, compact = false }: { now?: number | null; compact?: boolean } = {}) {
  const lead = day.main[0] ?? day.extras[0] ?? day.cont[0] ?? null;
  const contOnly = !day.main[0] && !day.extras[0] && Boolean(day.cont[0]);
  const name = personName(day.userId);
  let title = t('schedule.views.free');
  let time = '';
  let sub: string[] = [name];
  let lines = '';
  const used = new Set<ScheduleEntry>();
  const units = unitsOf(day);
  // What runs now leads the row: the state beside the times is the state of what the heading names.
  const running = day.rows.find((row) => row.state === 'now');
  const unit = units.find((item) => running && (item.lines ? item.lines.includes(running.entry) : item.entry === running.entry)) ?? units[0];
  let more = '';
  if (unit?.lines) {
    title = unit.entry.shift_type?.name ?? '';
    time = unitTime(unit);
    sub.push(unitCountText(unit));
    if (!compact) lines = day.rows.filter((row) => !row.cont && unit.lines!.includes(row.entry)).map(lessonLine).join('');
    for (const entry of unit.lines) used.add(entry);
  } else if (lead) {
    const first = unit?.entry ?? lead;
    used.add(first);
    title = first.shift_type?.name ?? '';
    const subject = overlayLabel(first.shift_type, first.field_values);
    time = contOnly ? untilShort(first) : unit?.cancelled ? unitTime(unit) : timeText(first);
    sub.push(subject, rowMeta(first, false) === subject ? '' : rowMeta(first, false), first.note ?? '');
    if (contOnly) sub.push(t('schedule.day.continuesFrom', { day: shortDate(addLocalDays(day.dateKey, -1)) }));
  }
  // A further plan of the day stands on one line, with its own span.
  for (const other of units.filter((item) => item !== unit)) {
    if (!other.lines) continue;
    more += extraLine(other.entry, false);
    for (const entry of other.lines) used.add(entry);
  }
  const rest = more + day.rows.filter((row) => !used.has(row.entry)).map((row) => extraLine(row.entry, row.cont)).join('');
  const own = unit ? day.rows.filter((row) => (unit.lines ? unit.lines.includes(row.entry) : row.entry === unit.entry)) : [];
  const rows = own.length ? own : day.rows;
  const current = rows.find((row) => row.state === 'now') ?? rows.find((row) => row.state === 'next') ?? rows.filter((row) => row.state !== 'cancelled').at(-1);
  const status = stateText(current, now);
  return `<button type="button" class="sv-row${lead ? '' : ' sv-row--free'}${unit?.cancelled ? ' is-cancelled' : ''}" data-action="sv-open" data-user="${day.userId}" data-date="${day.dateKey}">`
    + `<span class="sv-row__disc" aria-hidden="true">${disc(day.userId)}</span>`
    + `<span class="sv-row__head"><span class="sv-row__main"><span class="sv-row__title">${esc(title)}</span><span class="sv-row__sub">${esc([...new Set(sub.filter(Boolean))].join(' \u00b7 '))}</span></span>`
    + `<span class="sv-row__end"><span class="sv-row__time">${esc(time)}</span>${status.text ? `<span class="sv-row__state sv-row__state--${status.kind}">${esc(status.text)}</span>` : ''}</span></span>`
    + (compact || !lead ? '' : barHtml(day, now))
    + (lines || rest ? `<span class="sv-row__lines">${lines}${rest}</span>` : '')
    + '</button>';
}

/** The people of one day as one card: the free ones in its first line. `keep` has a row even when free. */
export function dayCardHtml(dateKey: string, ids: number[], { compact = false, keep = null }: { compact?: boolean; keep?: number | null } = {}) {
  const now = dateKey === todayKey() && !compact ? nowMinutes() : null;
  const { busy, free } = splitFree(ui.index, ids, [dateKey], keep);
  return `<div class="sv-card sv-list">${freeLineHtml(free, dateKey)}${daysOf(dateKey, busy, now).map((day) => personRowHtml(day, { now, compact })).join('')}</div>`;
}

/** The heading of a day: "Morgen" and its date. */
export const dayHeading = (dateKey: string) =>
  `<h2 class="sv-heading">${esc(dayTitle(dateKey))} <span class="sv-heading__date">${esc(shortDate(dateKey))}</span></h2>`;

function listHtml() {
  const ids = shownIds('day');
  const following = Array.from({ length: FOLLOWING_DAYS }, (_, i) => addLocalDays(ui.date, i + 1))
    .filter((dateKey) => dateKey <= ui.to)
    .map((dateKey) => `<section class="sv-following">${dayHeading(dateKey)}${dayCardHtml(dateKey, ids, { compact: true })}</section>`).join('');
  return `${dayCardHtml(ui.date, ids)}${following}`;
}

// ---------------------------------------------------------------- timeline

/** Overlapping blocks of one person stand side by side. */
function lanes(spans: Span[]): { lane: number; of: number }[] {
  const ends: number[] = [];
  const lane = spans.map(([start, end]) => {
    let index = ends.findIndex((taken) => taken <= start);
    if (index < 0) index = ends.length;
    ends[index] = end;
    return index;
  });
  return lane.map((index) => ({ lane: index, of: ends.length }));
}

function timelineHtml() {
  // Only people with something get a column; the free ones stand in a line above.
  const { busy, free } = splitFree(ui.index, shownIds('day'), [ui.date]);
  const freeLine = freeLineHtml(free, ui.date, { loose: true });
  if (!busy.length) return freeLine;
  const now = ui.date === todayKey() ? nowMinutes() : null;
  const persons = daysOf(ui.date, busy, now);
  const [fromHour, toHour] = timelineHours(persons, now);
  const from = fromHour * 60;
  const length = (toHour - fromHour) * 60;
  const at = (minutes: number) => (((minutes - from) / length) * 100).toFixed(2) + '%';
  const hours = [];
  for (let hour = fromHour; hour < toHour; hour += 2) hours.push(`<span class="sv-axis__hour" style="inset-block-start:${at(hour * 60)}">${esc(hourAxisText(hour))}</span>`);
  const columns = persons.map((day) => {
    // A cancelled lesson keeps its place, struck through.
    const spans = day.rows.map((row) => ({ row, span: clockSpan(isCancelled(row.entry) ? { ...row.entry, cancelled: false } : row.entry, row.cont) })).filter((item) => item.span);
    // A night that ended before the axis starts stands above it, with the whole-day entries.
    const over = spans.filter((item) => item.span![1] <= from);
    const timed = spans.filter((item) => item.span![1] > from).map(({ row, span }) => ({ row, span: [Math.max(span![0], from), span![1]] as [number, number] })).sort((a, b) => a.span[0] - b.span[0]);
    const placed = lanes(timed.map((item) => item.span!));
    const blocks = timed.map(({ row, span }, i) => {
      const entry = row.entry;
      const [start, end] = span!;
      const word = entryWord(entry, day.timetable);
      const time = row.cont ? untilShort(entry) : timeText(entry);
      const changed = changeWords(entry);
      const meta = [...changed, rowMeta(entry, day.timetable)].filter(Boolean).join(' \u00b7 ');
      const style = `${colorStyle(entry.shift_type).replace(/"$/, '')};inset-block-start:${at(start)};block-size:${((Math.max(end - start, 30) / length) * 100).toFixed(2)}%;inset-inline-start:${(placed[i].lane * 100) / placed[i].of}%;inline-size:${100 / placed[i].of}%"`;
      // A lesson is too low for a second line: there the sign of the month stands for the words.
      const low = end - start < 75;
      const sign = changed.length && low ? `<i data-lucide="${isCancelled(entry) ? 'ban' : 'repeat'}" class="sv-month__sign sv-block__sign" aria-hidden="true"></i>` : '';
      return `<button type="button" class="sv-block sv-shift${entry.source === 'pattern' || entry.source === 'plan' ? ' sv-shift--plan' : ''}${isCancelled(entry) ? ' is-cancelled' : ''}"${style} data-action="sv-open" data-user="${day.userId}" data-date="${row.cont && entry.source === 'plan' ? entry.date_key : day.dateKey}"${lessonAttr(entry)} aria-label="${esc([`${personName(day.userId)}: ${word} ${time}`, ...changed].join(', '))}">`
        + wordHtml(word, entryShort(entry, day.timetable))
        + (end - start >= 100 ? `<span class="sv-block__time">${esc(time)}</span>` : '')
        + sign
        + ((end - start >= 180 || (changed.length && !low)) && meta ? `<span class="sv-block__time">${esc(meta)}</span>` : '')
        + '</button>';
    }).join('');
    const allDay = day.rows.filter((row) => !hasClockTimes(row.entry.shift_type) && !isCancelled(row.entry)).map((row) =>
      `<button type="button" class="sv-shift sv-allday" ${colorStyle(row.entry.shift_type)} data-action="sv-open" data-user="${day.userId}" data-date="${day.dateKey}">${wordHtml(row.entry.shift_type?.name ?? '', row.entry.shift_type?.short_code)}</button>`).join('')
      + over.filter(({ row }) => !isCancelled(row.entry)).map(({ row }) => `<button type="button" class="sv-shift sv-allday sv-shift--plan" ${colorStyle(row.entry.shift_type)} data-action="sv-open" data-user="${day.userId}" data-date="${day.dateKey}" aria-label="${esc(`${personName(day.userId)}: ${row.entry.shift_type?.name ?? ''} ${untilShort(row.entry)}`)}">${wordHtml(untilShort(row.entry))}</button>`).join('');
    return `<div class="sv-col"><div class="sv-col__head">${disc(day.userId, 24)}<span class="sv-col__name">${esc(persons.length > 2 ? syllables(personName(day.userId)) : personName(day.userId))}</span></div>`
      + `<div class="sv-col__allday">${allDay}</div>`
      + `<div class="sv-col__body">${blocks}</div></div>`;
  }).join('');
  const line = now !== null && now >= from && now <= from + length
    ? `<span class="sv-nowline" style="inset-block-start:${at(now)}"><span class="sv-nowline__label">${esc(minuteText(now))}</span></span>` : '';
  return `${freeLine}<div class="sv-timeline sv-card${persons.length > 2 ? ' sv-timeline--stack' : ''}" style="--sv-hours:${toHour - fromHour};--sv-columns:${persons.length}">`
    + `<div class="sv-axis" aria-hidden="true"><div class="sv-axis__body">${hours.join('')}${line}</div></div>`
    + `<div class="sv-cols">${columns}</div></div>`;
}

function modeHtml() {
  const item = (mode: string, label: string) => `<button type="button" class="segmented__item${ui.dayMode === mode ? ' is-active' : ''}" data-action="sv-mode" data-mode="${mode}" aria-pressed="${ui.dayMode === mode}">${esc(label)}</button>`;
  return `<div class="segmented sv-mode" role="group" aria-label="${esc(t('schedule.views.modeLabel'))}">${item('list', t('schedule.views.list'))}${item('timeline', t('schedule.views.timeline'))}</div>`;
}

/** The content of Tag. Wide: the timeline alone, the list stands in the right-hand column (index.ts). */
export function renderDay(wide: boolean) {
  if (wide) return `${stripHtml()}${timelineHtml()}`;
  return `${stripHtml()}<div class="sv-daytools">${freeHtml()}${modeHtml()}</div>${ui.dayMode === 'timeline' ? timelineHtml() : listHtml()}`;
}
