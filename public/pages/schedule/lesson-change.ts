// The change of one lesson on one day (PUT /schedule/day-changes), and the time off that own times of a shift leave
// open. Pure: the queue applies these to the day it reads, the sheet applies them to what it shows.
import type { ScheduleEntry } from './types.ts';

/** A change as the server stores it: the whole change of one lesson on one day. */
export interface LessonChange {
  cancelled: boolean;
  subject_id: number | null;
  title: string | null;
  room: string | null;
  teacher: string | null;
  start_time: string | null;
  end_time: string | null;
  note: string | null;
}

/** What a person does to a lesson. Each leaves alone what it does not name. */
export type LessonPatch =
  | { do: 'cancel' }
  | { do: 'hold' }
  /** `name` and `shownRoom` only serve what is drawn before the answer. */
  | { do: 'substitute'; subjectId: number | null; title: string | null; room: string; teacher: string; name: string; shownRoom: string }
  | { do: 'room'; room: string }
  | { do: 'time'; start: string; end: string }
  | { do: 'note'; text: string }
  | { do: 'clear' };

const EMPTY: LessonChange = { cancelled: false, subject_id: null, title: null, room: null, teacher: null, start_time: null, end_time: null, note: null };

/** The stored change of an entry, without its id. */
export function changeOf(entry: ScheduleEntry): LessonChange | null {
  if (!entry.change) return null;
  return Object.fromEntries(Object.keys(EMPTY).map((key) => [key, entry.change![key] ?? EMPTY[key as keyof LessonChange]])) as unknown as LessonChange;
}

/** Room, teacher and times the plan itself has for this lesson. */
export function plannedOf(entry: ScheduleEntry) {
  const planned = entry.original;
  return {
    name: String(planned?.name ?? entry.shift_type?.name ?? ''),
    room: String((planned ? planned.room : entry.lesson?.room) ?? ''),
    teacher: String((planned ? planned.teacher : entry.lesson?.teacher) ?? ''),
    start: String((planned ? planned.start_time : entry.shift_type?.start_time) ?? ''),
    end: String((planned ? planned.end_time : entry.shift_type?.end_time) ?? ''),
  };
}

export const sameChange = (a: LessonChange | null, b: LessonChange | null) =>
  Object.keys(EMPTY).every((key) => (a ?? EMPTY)[key as keyof LessonChange] === (b ?? EMPTY)[key as keyof LessonChange]);

/** The change after `patch`; null = nothing differs from the plan. */
function nextChange(entry: ScheduleEntry, patch: LessonPatch): LessonChange | null {
  if (patch.do === 'clear') return null;
  const planned = plannedOf(entry);
  const next: LessonChange = { ...EMPTY, ...changeOf(entry) };
  // What was changed about the lesson is kept while it is cancelled, and applies again when it takes place.
  if (patch.do === 'cancel') return { ...next, cancelled: true };
  if (patch.do === 'note') next.note = patch.text.trim() || null;
  else {
    next.cancelled = false;
    if (patch.do === 'substitute') {
      next.subject_id = patch.subjectId;
      next.title = patch.title;
      next.room = patch.room.trim() || null;
      next.teacher = patch.teacher.trim() || null;
    } else if (patch.do === 'room') {
      const room = patch.room.trim();
      // Without a substitute, the planned room is no change; with one, it says "stays here".
      next.room = !room || (next.subject_id == null && !next.title && room === planned.room) ? null : room;
    } else if (patch.do === 'time') {
      const same = patch.start === planned.start && patch.end === planned.end;
      next.start_time = same ? null : patch.start;
      next.end_time = same ? null : patch.end;
    }
  }
  return sameChange(next, null) ? null : next;
}

/** The entry as it will read once `patch` is written, for drawing at once. */
export function withPatch(entry: ScheduleEntry, patch: LessonPatch): ScheduleEntry {
  const change = nextChange(entry, patch);
  const planned = plannedOf(entry);
  let name = String(entry.shift_type?.name ?? '');
  let room = String(entry.lesson?.room ?? '');
  let teacher = String(entry.lesson?.teacher ?? '');
  if (!change || change.cancelled) [name, room, teacher] = [planned.name, planned.room, planned.teacher];
  else if (patch.do === 'substitute') [name, room, teacher] = [patch.name, change.room ?? patch.shownRoom, change.teacher ?? ''];
  else if (patch.do === 'room') room = change.room ?? planned.room;
  // Back again, with what was kept; the subject's own name comes with the answer.
  else if (patch.do === 'hold') [name, room, teacher] = [change.title ?? name, change.room ?? planned.room, change.teacher ?? planned.teacher];
  return {
    ...entry,
    cancelled: Boolean(change?.cancelled),
    change: change ? { id: entry.change?.id ?? 0, ...change } : null,
    original: change ? { name: planned.name, room: planned.room, teacher: planned.teacher, start_time: planned.start, end_time: planned.end } : null,
    note: change?.note ?? null,
    lesson: entry.lesson ? { ...entry.lesson, title: name, room: room || null, teacher: teacher || null } : entry.lesson,
    shift_type: entry.shift_type ? { ...entry.shift_type, name, start_time: change?.start_time ?? planned.start, end_time: change?.end_time ?? planned.end } : entry.shift_type,
  };
}

// ---------------------------------------------------------------- time off

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export interface Span { start_time: string; end_time: string }

/** What own times leave of the shift type's span: the part before and the part after. */
export function timeOff(type: { start_time?: string | null; end_time?: string | null } | null | undefined, start: string, end: string): Span[] {
  if (!type?.start_time || !type.end_time) return [];
  const from = minutes(type.start_time);
  const rel = (time: string) => (minutes(time) - from + 1440) % 1440;
  const length = rel(type.end_time) || 1440;
  const spans: Span[] = [];
  if (rel(start) > 0 && rel(start) < length) spans.push({ start_time: type.start_time, end_time: start });
  if (rel(end) > 0 && rel(end) < length) spans.push({ start_time: end, end_time: type.end_time });
  return spans;
}

/** The lessons that still take place inside one of the spans. */
export function lessonsWithin(entries: ScheduleEntry[], spans: Span[]) {
  return entries.filter((entry) => {
    const type = entry.shift_type;
    if (entry.source !== 'plan' || entry.cancelled || !type?.start_time || !type.end_time) return false;
    return spans.some((span) => minutes(type.start_time!) < (minutes(span.end_time) || 1440) && minutes(type.end_time!) > minutes(span.start_time));
  });
}

/** The extras that stand for the time off next to own times: an absence with own times. */
export const restExtras = (entries: ScheduleEntry[]) => entries.filter((entry) => entry.source === 'extra' && entry.own_times && entry.absence);
