/**
 * The lessons of one plan on one day are one entry of the calendar ("Schule · Mia 08:00 - 13:20"), and so are several
 * entries of the rotation (a timetable not yet converted): every view, the month marks and the legend read the entries
 * as they come out of here. Its detail lists the lessons.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { dateText, shiftTimeText } from '/utils/date-format.ts';
import { CATEGORY_COLORS, changeWords, isLessonPlan, planBlockName } from '/utils/schedule-plan.ts';
import { clockMinutes, hasClockTimes, MINUTES_PER_DAY, rowMeta, rowTitle, shiftMinutes } from '/utils/schedule-today.ts';
import type { ScheduleEntry } from '/utils/schedule-types.ts';
import type { CalendarScheduleEntry } from './state.ts';

const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** From the first to the last of the lessons that take place; none of them: no times. */
function span(lessons: CalendarScheduleEntry[]) {
  const times = lessons.map((entry) => entry.shift_type as unknown as ScheduleEntry['shift_type']).filter((type) => hasClockTimes(type));
  if (!times.length) return { start_time: null, end_time: null };
  const start = Math.min(...times.map((type) => clockMinutes(type!.start_time)));
  const end = Math.max(...times.map((type) => clockMinutes(type!.start_time) + shiftMinutes(type)!));
  return { start_time: clock(start), end_time: clock(end % MINUTES_PER_DAY) };
}

function lessonDay(lessons: CalendarScheduleEntry[], name: string, color: string | null): CalendarScheduleEntry {
  lessons.sort((a, b) => String(a.shift_type!.start_time ?? '').localeCompare(String(b.shift_type!.start_time ?? '')));
  const active = lessons.filter((entry) => !entry.cancelled);
  const lead = active[0] ?? lessons[0];
  return {
    ...lead,
    lessons,
    cancelled: !active.length,
    lesson: undefined,
    note: null,
    field_values: {},
    // Without the lead's id: the legend then lists the day under its own name, not under a lesson's shift type.
    shift_type: { ...lead.shift_type!, id: undefined as unknown as number, name, short_code: null, fields: [], color: color ?? lead.shift_type!.color, ...span(active) },
  };
}

/** What groups an entry with others of its day: its plan of lessons, or the rotation as a whole. */
function groupOf(entry: CalendarScheduleEntry): string | null {
  if (!entry.shift_type) return null;
  if (entry.source === 'plan') return isLessonPlan(entry.plan) ? `${entry.date_key}:${entry.user_id}:${entry.plan_id}` : null;
  return entry.source === 'pattern' ? `${entry.date_key}:${entry.user_id}:rotation` : null;
}

/** A plan's day of lessons is one entry even with one lesson, the rotation only with several (as in the week view). */
const isDay = (entries: CalendarScheduleEntry[]) => entries[0].source === 'plan' || entries.length > 1;

function groups(entries: CalendarScheduleEntry[]) {
  const days = new Map<string, CalendarScheduleEntry[]>();
  for (const entry of entries) {
    const key = groupOf(entry);
    if (key) days.set(key, [...(days.get(key) ?? []), entry]);
  }
  return days;
}

/** Whether a rotation's day has to be named: then the rotations are asked for. */
export const hasRotationDay = (entries: CalendarScheduleEntry[]) => [...groups(entries).values()].some((day) => day[0].source === 'pattern' && day.length > 1);

/**
 * A day of school (of a plan or of the rotation) becomes one entry where its first lesson stood. Everything else stays
 * as it came, several appointments of a club included; what is cancelled outside a school day is not drawn.
 */
export function mergeLessonDays(entries: CalendarScheduleEntry[], rotations: { id: number; name: string }[] = []): CalendarScheduleEntry[] {
  const days = groups(entries);
  const drawn = new Set<string>();
  return entries.flatMap((entry) => {
    const key = groupOf(entry);
    const day = key ? days.get(key)! : null;
    if (!day || !isDay(day)) return entry.cancelled ? [] : [entry];
    if (drawn.has(key!)) return [];
    drawn.add(key!);
    if (entry.source === 'plan') return [lessonDay(day, planBlockName(entry as unknown as ScheduleEntry), CATEGORY_COLORS[entry.plan?.category ?? 'other'] ?? null)];
    const rotation = rotations.find((item) => Number(item.id) === Number(entry.pattern_id))?.name;
    return [lessonDay(day, rotation || t('schedule.views.entries', { count: day.length }), null)];
  });
}

/** "08:00 - 13:20", or that nothing of the day takes place. */
export const lessonDayTime = (entry: CalendarScheduleEntry, { suffix = true }: { suffix?: boolean } = {}) =>
  (entry.cancelled ? t('schedule.lesson.allCancelled') : shiftTimeText(entry.shift_type!, { suffix }));

function lessonRowHtml(entry: CalendarScheduleEntry) {
  const row = entry as unknown as ScheduleEntry;
  const words = changeWords(row);
  // A rotation's lesson is named by its subject, the values beside it (the room) stand where a plan has its room.
  const rotation = entry.source === 'pattern';
  const name = rotation ? rowTitle(row, true) : entry.shift_type!.name;
  const room = rotation ? rowMeta(row, true) : entry.lesson?.room ?? '';
  // A substitute is named: the subject stands as the lesson's name, the teacher beside the word.
  const note = entry.cancelled ? words : [...words, ...(words.length && entry.lesson?.teacher ? [entry.lesson.teacher] : []), ...(rotation && entry.note ? [entry.note] : [])];
  return `<li class="lesson-day__row${entry.cancelled ? ' is-cancelled' : ''}">`
    + `<span class="lesson-day__time">${esc(shiftTimeText(entry.shift_type!, { suffix: false }))}</span>`
    + `<span class="lesson-day__name">${esc(name)}</span>`
    + `<span class="lesson-day__room">${esc(room)}</span>`
    + (note.length ? `<span class="lesson-day__note">${esc(note.join(' \u00b7 '))}</span>` : '')
    + '</li>';
}

export function lessonDayDetailHtml(entry: CalendarScheduleEntry, owner: string): string {
  const type = entry.shift_type!;
  return '<div class="schedule-entry-detail">'
    + `<div class="schedule-entry-detail__head"><span class="agenda-holiday__dot" style="--holi-color:${esc(type.color)}"></span><small>${esc(lessonDayTime(entry))}</small></div>`
    + `<p class="lesson-day__who">${esc([owner, dateText(entry.date_key, { weekday: true }), entry.plan?.name].filter(Boolean).join(' \u00b7 '))}</p>`
    + `<ul class="lesson-day">${entry.lessons!.map(lessonRowHtml).join('')}</ul>`
    + `<button type="button" class="btn btn--secondary lesson-day__open" data-action="open-schedule-day">${esc(t('schedule.openInSchedule'))}</button>`
    + '</div>';
}

/** The address of one day of the schedule: shown for this visit, the remembered view stays. */
export const scheduleDayPath = (dateKey: string) => `/schedule/day?date=${dateKey}&visit=1`;
