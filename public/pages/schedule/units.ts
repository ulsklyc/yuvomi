// What a day of one person consists of when it is read as words: a shift, or a block (a day of lessons from one
// plan, a timetable rotation) with its lines. Pure but for the category words.
import type { ScheduleEntry } from './types.ts';
import { compactSpanText, clockMinutes, hasClockTimes, shiftMinutes, MINUTES_PER_DAY } from '/utils/schedule-today.ts';
import { CATEGORY_COLORS, isCancelled, isPlanBlock, isPlanEntry, planBlockName } from '/utils/schedule-plan.ts';
import { t } from '/i18n.js';
import type { PersonDay } from './model.ts';

export interface DayUnit {
  /** What colours and names the unit; for a block a stand-in with the block's word and span. */
  entry: ScheduleEntry;
  /** The entries of a block, cancelled ones included; null for a single shift. */
  lines: ScheduleEntry[] | null;
  /** Comes from a plan of lessons (not from a timetable rotation). */
  fromPlan: boolean;
  /** Nothing of it takes place on this day. */
  cancelled: boolean;
}

const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

function spanOf(entries: ScheduleEntry[]) {
  const timed = entries.filter((entry) => hasClockTimes(entry.shift_type));
  if (!timed.length) return { start_time: null, end_time: null };
  const start = Math.min(...timed.map((entry) => clockMinutes(entry.shift_type!.start_time)));
  const end = Math.max(...timed.map((entry) => clockMinutes(entry.shift_type!.start_time) + shiftMinutes(entry.shift_type)!));
  return { start_time: hhmm(start), end_time: hhmm(end % MINUTES_PER_DAY) };
}

function block(lines: ScheduleEntry[], name: string, color: string | null | undefined, fromPlan: boolean): DayUnit {
  const active = lines.filter((entry) => !isCancelled(entry));
  const lead = active[0] ?? lines[0];
  // The block names a room only when all of it takes place there.
  const rooms = new Set((active.length ? active : lines).map((entry) => entry.lesson?.room ?? null));
  return {
    entry: {
      ...lead, field_values: {}, note: null, cancelled: !active.length,
      ...(lead.lesson && rooms.size > 1 ? { lesson: { ...lead.lesson, room: null } } : {}),
      shift_type: { ...lead.shift_type!, name, short_code: '', fields: [], color: color ?? lead.shift_type!.color, ...spanOf(active.length ? active : lines) },
    },
    lines,
    fromPlan,
    cancelled: !active.length,
  };
}

const single = (entry: ScheduleEntry): DayUnit => ({ entry, lines: null, fromPlan: isPlanEntry(entry), cancelled: isCancelled(entry) });

/**
 * The main entries of a day as units: a day of school first, then by the clock, what is cancelled last.
 * `rotationName` names the block of a timetable rotation.
 */
export function dayUnits(day: PersonDay, rotationName: (entry: ScheduleEntry) => string): DayUnit[] {
  const own = day.main.filter((entry) => !isPlanEntry(entry));
  const units: DayUnit[] = day.timetable ? [block(own, rotationName(own[0]), null, false)] : own.map(single);
  const byPlan = new Map<number, ScheduleEntry[]>();
  for (const entry of day.main.filter(isPlanEntry)) byPlan.set(entry.plan_id!, [...(byPlan.get(entry.plan_id!) ?? []), entry]);
  for (const entries of byPlan.values()) {
    if (isPlanBlock(entries)) units.push(block(entries, planBlockName(entries[0]), CATEGORY_COLORS[entries[0].plan?.category ?? 'other'], true));
    else units.push({ ...single(entries[0]), entry: entries[0] });
  }
  // A day of lessons names the day; an own-times entry (office, a club) stands where its time is.
  const rank = (unit: DayUnit) => (unit.cancelled ? 2 : unit.fromPlan && unit.lines ? 0 : 1);
  const start = (unit: DayUnit) => (hasClockTimes(unit.entry.shift_type) ? clockMinutes(unit.entry.shift_type.start_time) : -1);
  return units.sort((a, b) => rank(a) - rank(b) || start(a) - start(b));
}

/** "6 Stunden" for a day of school, "2 Einträge" else; cancelled ones are named. */
export function unitCountText(unit: DayUnit) {
  const lines = unit.lines ?? [];
  const active = lines.filter((entry) => !isCancelled(entry)).length;
  const lessons = ['school', 'vocational'].includes(lines[0]?.plan?.category ?? '');
  const parts = [t(lessons ? 'schedule.plans.lessons' : 'schedule.views.entries', { count: active })];
  if (lines.length > active) parts.push(t('schedule.plans.cancelledCount', { count: lines.length - active }));
  return parts.join(' \u00b7 ');
}

export function unitTime(unit: DayUnit) {
  if (!unit.cancelled) return compactSpanText(unit.lines ?? [unit.entry]);
  return t((unit.lines?.length ?? 1) > 1 ? 'schedule.lesson.allCancelled' : 'schedule.plans.cancelled');
}
