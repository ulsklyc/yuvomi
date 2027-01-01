// The view of one lesson inside the day sheet, and the form for own times of a shift. Markup and what a filled
// form means; the day sheet keeps the state and writes.
import type { ScheduleEntry, ShiftType } from './types.ts';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { esc } from '/utils/html.ts';
import { changeWords, isCancelled, lessonRoom, lessonTeacher } from '/utils/schedule-plan.ts';
import { hasClockTimes, clockMinutes } from '/utils/schedule-today.ts';
import { shiftTypeLabel } from '/utils/shift-label.ts';
import { plannedOf, timeOff, lessonsWithin, type LessonPatch } from './lesson-change.ts';
import { colorStyle, minuteText, timeText } from './parts.ts';

export type LessonMode = 'substitute' | 'room' | 'time' | 'times' | null;

/** What is typed into the forms of this view, by input name; only what was touched. */
export type LessonForm = Record<string, string>;

export interface Subject { id: number; name: string; short_name?: string | null; room?: string | null; teacher?: string | null }

const clock = (time: string) => (time ? minuteText(clockMinutes(time), { suffix: false }) : '');

const saveButton = () => '<button type="submit" class="btn btn--primary">' + esc(t('schedule.save')) + '</button>';

function input(label: string, name: string, value: string, { type = 'text', hint = '', attrs = '' } = {}) {
  return '<label class="day-lesson__input"><span class="day-sheet__label">' + esc(label) + (hint ? ' <span class="day-sheet__hint">' + esc(hint) + '</span>' : '') + '</span>'
    + '<input class="form-input" type="' + type + '" name="' + name + '" value="' + esc(value) + '"' + attrs + (type === 'text' ? ' autocomplete="off"' : '') + '></label>';
}

/** An end at or before the start means the next day. */
export const endsNextDay = (start?: string, end?: string) => Boolean(start && end && end <= start);

/** A lesson that ended the same day so far: an end before the start is more likely a slip than a night. */
export function asksForEnd(entry: ScheduleEntry) {
  const planned = plannedOf(entry);
  return !endsNextDay(planned.start, planned.end) && !endsNextDay(entry.shift_type?.start_time ?? '', entry.shift_type?.end_time ?? '');
}

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** The end that keeps the length of `start`–`end` for a new start. */
export function movedEnd(start: string, end: string, newStart: string) {
  const at = (minutesOf(newStart) + minutesOf(end) - minutesOf(start) + 1440) % 1440;
  return `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;
}

/** From and until, and beside them what an end before the start means. */
function timeInputs(value: LessonForm, ask: boolean) {
  return '<div class="day-lesson__times">' + input(t('schedule.lesson.from'), 'start', value.start, { type: 'time', attrs: ' required' })
    + input(t('schedule.lesson.until'), 'end', value.end, { type: 'time', attrs: ' required' }) + '</div>'
    + '<p class="form-hint day-lesson__overnight" role="status"' + (endsNextDay(value.start, value.end) ? '' : ' hidden') + '>'
    + esc(t(ask ? 'schedule.lesson.endBeforeStart' : 'schedule.lesson.nextDay')) + '</p>';
}

/** The subject a typed name means: the person's own of that name, else none (then it stands as typed). */
const subjectNamed = (subjects: Subject[], name: string) => {
  const wanted = name.trim().toLocaleLowerCase();
  return subjects.find((subject) => subject.name.trim().toLocaleLowerCase() === wanted) ?? null;
};

/** The values the forms start with, before anything was typed. */
export function formDefaults(mode: LessonMode, entry: ScheduleEntry, subjects: Subject[], form: LessonForm): LessonForm {
  const planned = plannedOf(entry);
  const type = entry.shift_type;
  if (mode === 'substitute') {
    const substituted = entry.change && (entry.change.subject_id != null || entry.change.title);
    const subject = form.subject ?? (substituted ? String(type?.name ?? '') : '');
    const picked = subjectNamed(subjects, subject);
    // The new subject brings its usual room.
    const room = form.subject === undefined ? lessonRoom(entry) : String(picked?.room || planned.room);
    return { subject, room, teacher: substituted ? String(entry.change!.teacher ?? '') : '' };
  }
  if (mode === 'room') return { room: lessonRoom(entry) };
  return { start: String(type?.start_time ?? ''), end: String(type?.end_time ?? '') };
}

/** What a submitted form asks for. */
export function patchOf(mode: LessonMode, entry: ScheduleEntry, subjects: Subject[], form: LessonForm): LessonPatch | null {
  const value = { ...formDefaults(mode, entry, subjects, form), ...form };
  if (mode === 'substitute') {
    const name = String(value.subject ?? '').trim();
    if (!name) return null;
    const subject = subjectNamed(subjects, name);
    return {
      do: 'substitute', subjectId: subject?.id ?? null, title: subject ? null : name,
      room: value.room ?? '', teacher: value.teacher ?? '', name: subject?.name ?? name, shownRoom: value.room ?? '',
    };
  }
  if (mode === 'room') return { do: 'room', room: value.room ?? '' };
  if (mode === 'time') return value.start && value.end ? { do: 'time', start: value.start, end: value.end } : null;
  return null;
}

function formHtml(mode: LessonMode, entry: ScheduleEntry, subjects: Subject[], form: LessonForm) {
  const value = { ...formDefaults(mode, entry, subjects, form), ...form };
  let fields = '';
  if (mode === 'substitute') {
    const chosen = subjectNamed(subjects, value.subject);
    const chips = subjects.map((subject) => '<button type="button" class="filter-chip' + (chosen?.id === subject.id ? ' filter-chip--active' : '') + '" data-panel="subject" data-name="' + esc(subject.name) + '" aria-pressed="' + (chosen?.id === subject.id) + '">' + esc(subject.name) + '</button>').join('');
    fields = (chips ? '<div class="day-sheet__chips" role="group" aria-label="' + esc(t('schedule.plans.subject')) + '">' + chips + '</div>' : '')
      + input(t('schedule.plans.subject'), 'subject', value.subject, { attrs: ' required maxlength="100"' })
      + input(t('schedule.plans.room'), 'room', value.room, { attrs: ' maxlength="100"' })
      + input(t('schedule.plans.teacher'), 'teacher', value.teacher, { hint: t('schedule.plans.optional'), attrs: ' maxlength="100"' });
  } else if (mode === 'room') {
    fields = input(t('schedule.plans.room'), 'room', value.room, { attrs: ' maxlength="100"' });
  } else if (mode === 'time') {
    fields = timeInputs(value, asksForEnd(entry));
  } else return '';
  return '<form class="day-lesson__form" data-form="' + mode + '" data-dialog-actions>' + fields + '<div class="day-lesson__submit">' + saveButton() + '</div></form>';
}

function cardHtml(entry: ScheduleEntry, dateKey: string, person: string) {
  const planned = plannedOf(entry);
  const substituted = !isCancelled(entry) && entry.change && (entry.change.subject_id != null || entry.change.title);
  const where = [entry.lesson?.period != null ? t('schedule.plans.lessonNumber', { number: entry.lesson.period }) : '', person, dateText(dateKey, { weekday: true })].filter(Boolean).join(' · ');
  const details = [lessonRoom(entry), lessonTeacher(entry)].filter(Boolean).join(' · ');
  const words = [...changeWords(entry), substituted ? t('schedule.lesson.insteadOf', { name: planned.name }) : ''].filter(Boolean).join(' · ');
  return '<div class="day-sheet__shift day-lesson__card sv-shift sv-shift--plan' + (isCancelled(entry) ? ' is-cancelled' : '') + '"' + colorStyle(entry.shift_type) + '>'
    + '<h3 class="day-sheet__shift-name" tabindex="-1">' + esc(entry.shift_type?.name ?? '') + '</h3>'
    + '<span class="day-sheet__shift-time">' + esc(timeText(entry)) + '</span>'
    + '<span class="day-sheet__note">' + esc(where) + '</span>'
    + (details ? '<span class="day-sheet__note">' + esc(details) + '</span>' : '')
    + (words ? '<span class="day-lesson__state">' + esc(words) + '</span>' : '')
    + (entry.note ? '<span class="day-sheet__note">' + esc(entry.note) + '</span>' : '') + '</div>';
}

const actionTile = (action: string, icon: string, label: string, { open = false, hint = '' } = {}) =>
  '<button type="button" class="day-lesson__action" data-panel="' + action + '"' + (open ? ' aria-expanded="true"' : '') + '><i data-lucide="' + icon + '" class="sv-flip" aria-hidden="true"></i>'
  + '<span>' + esc(label) + '</span>' + (hint ? '<span class="day-sheet__hint">' + esc(hint) + '</span>' : '') + '</button>';

/** The end of the lessons that are left once everything from `entry` on is cancelled; '' = nothing is left. */
function endBefore(lessons: ScheduleEntry[], entry: ScheduleEntry) {
  const from = entry.shift_type?.start_time ?? '';
  return lessons.filter((other) => !isCancelled(other) && (other.shift_type?.start_time ?? '') < from)
    .map((other) => other.shift_type?.end_time ?? '').sort().at(-1) ?? '';
}

export function lessonViewHtml({ entry, lessons, subjects, mode, form, note, noteDirty, writable, dateKey, person }: {
  entry: ScheduleEntry | null; lessons: ScheduleEntry[]; subjects: Subject[]; mode: LessonMode; form: LessonForm;
  note: string; noteDirty: boolean; writable: boolean; dateKey: string; person: string;
}) {
  const back = '<button type="button" class="btn btn--ghost btn--sm day-lesson__back" data-panel="lesson-back"><i data-lucide="chevron-left" class="sv-flip" aria-hidden="true"></i>' + esc(t('schedule.lesson.back')) + '</button>';
  if (!entry) return back + '<p class="day-sheet__empty" role="status">' + esc(t('schedule.lesson.gone')) + '</p>';
  if (!writable) return back + cardHtml(entry, dateKey, person);
  const cancelled = isCancelled(entry);
  const tiles = cancelled
    ? actionTile('lesson-hold', 'rotate-ccw', t('schedule.lesson.hold'))
    : actionTile('lesson-cancel', 'ban', t('schedule.lesson.cancel'), { hint: t('schedule.views.oneTap') })
      + actionTile('mode-substitute', 'repeat', t('schedule.lesson.substitute'), { open: mode === 'substitute' })
      + actionTile('mode-room', 'door-open', t('schedule.plans.otherRoom'), { open: mode === 'room' })
      + actionTile('mode-time', 'clock', t('schedule.lesson.otherTime'), { open: mode === 'time', hint: t('schedule.lesson.onlyThisDay') });
  const noteForm = '<form class="day-sheet__field" data-form="lesson-note"><label class="day-sheet__label" for="day-lesson-note">' + esc(t('schedule.lesson.note')) + '</label>'
    + '<div class="day-sheet__inline" data-dialog-actions><input class="form-input" id="day-lesson-note" name="note" maxlength="200" autocomplete="off" placeholder="' + esc(t('schedule.lesson.notePlaceholder')) + '" value="' + esc(note) + '">'
    + '<button type="submit" class="btn btn--secondary" data-note-save' + (noteDirty ? '' : ' hidden') + '>' + esc(t('schedule.save')) + '</button></div></form>';
  // "From here on" means this plan: a club date in the evening stays.
  const samePlan = lessons.filter((other) => other.plan_id === entry.plan_id);
  const later = !cancelled && samePlan.some((other) => other !== entry && !isCancelled(other) && (other.shift_type?.start_time ?? '') >= (entry.shift_type?.start_time ?? ''));
  const end = later ? endBefore(samePlan, entry) : '';
  // With a date of another plan still to come, "done at" and "all cancelled" are not true: the number then.
  const follows = later && lessons.some((other) => other.plan_id !== entry.plan_id && !isCancelled(other)
    && (!end || (other.shift_type?.end_time ?? '') > end || (other.shift_type?.start_time ?? '') >= end));
  const going = samePlan.filter((other) => !isCancelled(other) && (other.shift_type?.start_time ?? '') >= (entry.shift_type?.start_time ?? '')).length;
  const hint = follows ? t('schedule.plans.lessons', { count: going }) : end ? t('schedule.lesson.endsAt', { time: clock(end) }) : t('schedule.lesson.allCancelled');
  const rows = (later ? '<button type="button" class="day-sheet__row" data-panel="lesson-cancel-from"><span>' + esc(t('schedule.lesson.cancelFrom')) + '</span><span class="day-sheet__row-hint">' + esc(hint) + '</span></button>' : '')
    + (entry.change ? '<button type="button" class="day-sheet__row" data-panel="lesson-clear"><span>' + esc(t('schedule.lesson.remove')) + '</span><span class="day-sheet__row-hint"><i data-lucide="undo-2" class="sv-flip" aria-hidden="true"></i></span></button>' : '');
  return back + cardHtml(entry, dateKey, person)
    + '<div class="day-lesson__actions">' + tiles + '</div>'
    + (cancelled ? '' : formHtml(mode, entry, subjects, form))
    + noteForm
    + (rows ? '<div class="day-sheet__rows">' + rows + '</div>' : '');
}

// ---------------------------------------------------------------- own times of a shift

const spanOf = (entry: ScheduleEntry) => entry.type_times ?? { start_time: entry.shift_type?.start_time ?? null, end_time: entry.shift_type?.end_time ?? null };

/** The lessons and club dates that still stand in the time a shortened shift leaves open. */
export function lessonsInTimeOff(own: ScheduleEntry | null, entries: ScheduleEntry[]) {
  if (!own?.own_times || !hasClockTimes(own.shift_type)) return [];
  return lessonsWithin(entries, timeOff(spanOf(own), own.shift_type!.start_time!, own.shift_type!.end_time!));
}

export function timesHtml({ own, entries, types, rest, mode, form }: {
  own: ScheduleEntry; entries: ScheduleEntry[]; types: ShiftType[]; rest: string; mode: LessonMode; form: LessonForm;
}) {
  const open = mode === 'times';
  const row = '<button type="button" class="day-sheet__row" data-panel="mode-times" aria-expanded="' + open + '"><span>' + esc(t('schedule.lesson.otherTime')) + '</span>'
    + '<span class="day-sheet__row-hint">' + esc(own.own_times ? timeText(own) : t('schedule.lesson.onlyThisDay')) + '<i data-lucide="chevron-' + (open ? 'down' : 'right') + '" class="sv-flip" aria-hidden="true"></i></span></button>';
  const off = lessonsInTimeOff(own, entries);
  const warning = off.length
    ? '<div class="day-lesson__off" role="status" data-dialog-actions><p>' + esc(t('schedule.lesson.inTimeOff', { count: off.length })) + '</p><button type="button" class="btn btn--secondary btn--sm" data-panel="cancel-off">' + esc(t('schedule.lesson.cancelThese')) + '</button></div>' : '';
  if (!open) return '<div class="day-sheet__rows">' + row + '</div>' + warning;
  const value: LessonForm = { ...formDefaults('time', own, [], {}), rest, ...form };
  // The rest of the day: free, or one of the whole-day types (holiday, sick).
  const choices = [{ id: '', name: t('schedule.freeDay') }, ...types.filter((type) => !hasClockTimes(type)).map((type) => ({ id: String(type.id), name: shiftTypeLabel(type) }))];
  const radios = choices.map((choice) => '<label class="day-lesson__choice"><input type="radio" name="rest" value="' + esc(choice.id) + '"' + (value.rest === choice.id ? ' checked' : '') + '><span>' + esc(choice.name) + '</span></label>').join('');
  return '<div class="day-sheet__rows">' + row + '</div>'
    + '<form class="day-lesson__form" data-form="times" data-dialog-actions>' + timeInputs(value, false)
    + '<fieldset class="day-lesson__rest"><legend class="day-sheet__label">' + esc(t('schedule.lesson.restIs')) + '</legend><div class="day-sheet__chips">' + radios + '</div></fieldset>'
    + '<div class="day-lesson__submit">' + saveButton()
    + (own.own_times ? '<button type="button" class="btn btn--secondary" data-panel="times-normal">' + esc(t('schedule.lesson.normalTime')) + '</button>' : '')
    + '</div></form>' + warning;
}
