// Entries that come from a plan (timetable, office hours, club): what every reader asks about them. Shared with the
// dashboard and the calendar, which may not reach into the schedule page's folder.
import type { ScheduleEntry } from '/utils/schedule-types.ts';
import { t } from '/i18n.js';

const PLAN_CATEGORIES = ['school', 'university', 'vocational', 'work', 'self_employed', 'club', 'other'] as const;
export type PlanCategory = typeof PLAN_CATEGORIES[number];

export const isPlanEntry = (entry: ScheduleEntry | null | undefined) => entry?.source === 'plan';
/** A lesson that was cancelled for this date. */
export const isCancelled = (entry: ScheduleEntry | null | undefined) => Boolean(entry?.cancelled);

/**
 * Whether an entry adds hours, shifts and nights: an absence never does, a plan lesson only when its plan counts as
 * working time and the lesson takes place.
 */
export function countsAsWork(entry: { source?: string; counts_as_work?: boolean; cancelled?: boolean; absence?: boolean }) {
  if (entry.absence) return false;
  return entry.source !== 'plan' || (Boolean(entry.counts_as_work) && !entry.cancelled);
}

// The keys stand written out: test:i18n only finds complete ones.
export const categoryName = (category: string) => ({
  school: () => t('schedule.plans.category.school'),
  university: () => t('schedule.plans.category.university'),
  vocational: () => t('schedule.plans.category.vocational'),
  work: () => t('schedule.plans.category.work'),
  self_employed: () => t('schedule.plans.category.selfEmployed'),
  club: () => t('schedule.plans.category.club'),
  other: () => t('schedule.plans.category.other'),
}[category as PlanCategory] ?? (() => t('schedule.plans.category.other')))();

/** The same for a box too narrow for that word ("Uni"), with its places to break where it needs two lines. */
export const categoryShort = (category: string) => ({
  school: () => t('schedule.plans.categoryShort.school'),
  university: () => t('schedule.plans.categoryShort.university'),
  vocational: () => t('schedule.plans.categoryShort.vocational'),
  work: () => t('schedule.plans.categoryShort.work'),
  self_employed: () => t('schedule.plans.categoryShort.selfEmployed'),
  club: () => t('schedule.plans.categoryShort.club'),
  other: () => t('schedule.plans.categoryShort.other'),
}[category as PlanCategory] ?? (() => t('schedule.plans.categoryShort.other')))();

/** One colour per category, so a school day looks the same every day of the week. */
export const CATEGORY_COLORS: Record<string, string> = {
  school: '#0F766E', university: '#2563EB', vocational: '#7C3AED', work: '#15803D',
  self_employed: '#B45309', club: '#0891B2', other: '#475569',
};

/** Categories whose day reads as one word ("Schule") with its lessons below. */
const DAY_CATEGORIES = new Set(['school', 'university', 'vocational']);

/** A plan of lessons (school, university, a timetable), not a club or one's own office hours. */
export const isLessonPlan = (plan: { category?: string; kind?: string } | null | undefined) =>
  DAY_CATEGORIES.has(plan?.category ?? '') || plan?.kind === 'timetable';

/** Whether the entries of one plan on one day are drawn as one block: a day of school, or several entries. */
export const isPlanBlock = (entries: ScheduleEntry[]) => entries.length > 1
  || isLessonPlan(entries[0]?.plan);

/** What a block is called: "Schule", "Uni", "Berufsschule", else the name of the plan. */
export function planBlockName(entry: Pick<ScheduleEntry, 'plan'>) {
  const plan: Partial<NonNullable<ScheduleEntry['plan']>> = entry.plan ?? {};
  const category = plan.category ?? 'other';
  return DAY_CATEGORIES.has(category) ? categoryName(category) : (plan.name || categoryName(category));
}

/** A shift of the viewer as `myShiftsToday` of GET /dashboard carries it. */
interface OwnShift {
  plan?: { id?: number; category?: string; kind?: string; name?: string } | null;
  shift_type?: { name?: string | null; short_code?: string | null; start_time?: string | null; end_time?: string | null } | null;
}

/**
 * The viewer's shifts of today with the lessons of one lesson plan as one: "Schule" from the first start to the last
 * end, `lessons` counting them. One lesson, clubs and shifts stay as they are. Cancelled ones are not in the answer.
 */
export function lessonDaysOf<T extends OwnShift>(shifts: T[]): (T & { lessons?: number })[] {
  const dayOf = (shift: T) => (shift.plan && isLessonPlan(shift.plan) ? shift.plan.id : undefined);
  const done = new Set<number>();
  return shifts.flatMap((shift) => {
    const plan = dayOf(shift);
    if (plan === undefined) return [shift];
    if (done.has(plan)) return [];
    done.add(plan);
    const lessons = shifts.filter((other) => dayOf(other) === plan);
    if (lessons.length < 2) return [shift];
    const times = (key: 'start_time' | 'end_time') => lessons.map((other) => String(other.shift_type?.[key] ?? '')).filter(Boolean).sort();
    return [{
      ...shift,
      lessons: lessons.length,
      shift_type: { ...shift.shift_type, name: planBlockName(shift as unknown as ScheduleEntry), short_code: null, start_time: times('start_time')[0], end_time: times('end_time').at(-1) },
    }];
  });
}

/** The room of a lesson (after a change), '' without one. */
export const lessonRoom = (entry: ScheduleEntry) => (isPlanEntry(entry) ? String(entry.lesson?.room ?? '') : '');
export const lessonTeacher = (entry: ScheduleEntry) => (isPlanEntry(entry) ? String(entry.lesson?.teacher ?? '') : '');

/** How many of these entries are cancelled, and how many take place differently than planned. */
export function changeCounts(entries: ScheduleEntry[]) {
  const cancelled = entries.filter((entry) => isPlanEntry(entry) && isCancelled(entry)).length;
  const changed = entries.filter((entry) => !isCancelled(entry) && changeWords(entry).length).length;
  return { cancelled, changed };
}

/** What was changed about a lesson on this date, in words. A cancelled lesson says only that. */
export function changeWords(entry: ScheduleEntry): string[] {
  if (!isPlanEntry(entry)) return [];
  if (isCancelled(entry)) return [t('schedule.plans.cancelled')];
  const change = entry.change;
  if (!change) return [];
  const substitute = change.subject_id != null || Boolean(change.title);
  return [
    substitute ? t('schedule.lesson.substitute') : '',
    !substitute && change.room && change.room !== entry.original?.room ? t('schedule.lesson.newRoom') : '',
    change.start_time ? t('schedule.lesson.newTime') : '',
  ].filter(Boolean);
}
