// The draft of a plan and what the editor does with it: templates, the lesson grid, appointments with their weekdays,
// the number of weeks, "from when". Pure: no DOM, no requests, no words.
import type { PlanCategory } from '/utils/schedule-plan.ts';
import { addLocalDays, parseLocalDateKey } from '/shared/date.ts';

export const MAX_WEEKS = 8;
export const MAX_PERIODS = 30;
export const MAX_BLOCKS = 60;

export interface PlanItem {
  id?: number;
  /** null = every week; 0 = week A. */
  week_index: number | null;
  weekday: number | null;
  date: string | null;
  period: number | null;
  start_time: string | null;
  end_time: string | null;
  subject_id: number | null;
  title: string | null;
  label: string | null;
  room: string | null;
  teacher: string | null;
  color: string | null;
}

export interface Period { number: number; start_time: string; end_time: string }
export interface Block { from: string; to: string }

export interface Plan {
  id?: number;
  revision?: number;
  series_id?: number;
  source_pattern_id?: number | null;
  user_id: number;
  name: string;
  category: PlanCategory;
  kind: 'timetable' | 'times';
  weeks: number;
  anchor_date: string;
  valid_from: string | null;
  valid_until: string | null;
  active: boolean;
  only_without_others: boolean;
  pause_school_holidays: boolean;
  pause_public_holidays: boolean;
  counts_as_work: boolean;
  periods: Period[];
  blocks: Block[];
  items: PlanItem[];
}

export interface Subject {
  id: number;
  user_id: number;
  name: string;
  short_name: string | null;
  room: string | null;
  teacher: string | null;
  color: string | null;
}

export const blankItem = (over: Partial<PlanItem> = {}): PlanItem => ({
  week_index: null, weekday: null, date: null, period: null, start_time: null, end_time: null,
  subject_id: null, title: null, label: null, room: null, teacher: null, color: null, ...over,
});

/** The Monday of the week of a day. */
export function mondayOf(dateKey: string) {
  const day = parseLocalDateKey(dateKey).getDay();
  return addLocalDays(dateKey, -((day + 6) % 7));
}


/** Which week of the rotation a day falls in: 0 = A. */
export function weekIndexOf(plan: Pick<Plan, 'weeks' | 'anchor_date'>, dateKey: string) {
  const days = Math.round((Number(parseLocalDateKey(mondayOf(dateKey))) - Number(parseLocalDateKey(mondayOf(plan.anchor_date)))) / 86400000);
  const weeks = Math.round(days / 7);
  return ((weeks % plan.weeks) + plan.weeks) % plan.weeks;
}

export const weekLetter = (index: number) => String.fromCharCode(65 + index);

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

export const TEMPLATES = ['school', 'university', 'vocational', 'work', 'shifts', 'self_employed', 'club', 'empty'] as const;
export type TemplateId = typeof TEMPLATES[number];

const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
const clock = (value: number) => `${String(Math.floor(value / 60) % 24).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;

const SCHOOL_PERIODS: readonly (readonly [string, string])[] = [
  ['08:00', '08:45'], ['08:50', '09:35'], ['09:55', '10:40'], ['10:45', '11:30'], ['11:45', '12:30'], ['12:35', '13:20'],
];
const LONG_PERIODS: readonly (readonly [string, string])[] = [
  ['08:15', '09:45'], ['10:15', '11:45'], ['12:15', '13:45'], ['14:15', '15:45'], ['16:15', '17:45'],
];
export const periodsFrom = (list: readonly (readonly [string, string])[]): Period[] =>
  list.map(([start_time, end_time], index) => ({ number: index + 1, start_time, end_time }));
export const PERIOD_PRESETS = { school: SCHOOL_PERIODS, university: LONG_PERIODS };

/** The period after the last one: five minutes later, as long as the last one. */
export function nextPeriod(periods: Period[]): Period {
  const last = periods[periods.length - 1];
  if (!last) return { number: 1, start_time: '08:00', end_time: '08:45' };
  const length = (minutes(last.end_time) - minutes(last.start_time) + 1440) % 1440 || 45;
  const start = minutes(last.end_time) + 5;
  return { number: last.number + 1, start_time: clock(start), end_time: clock(start + length) };
}

const everyWeekday = (days: number[], start_time: string, end_time: string, title: string) =>
  days.map((weekday) => blankItem({ weekday, start_time, end_time, title }));

/** What a template starts with. `titles` are the words of the prefilled appointments. */
export function templatePlan(id: Exclude<TemplateId, 'shifts'>, { userId, name, today, title = '' }: { userId: number; name: string; today: string; title?: string }): Plan {
  const base: Plan = {
    user_id: userId, name, category: 'other', kind: 'times', weeks: 1, anchor_date: mondayOf(today),
    valid_from: null, valid_until: null, active: true, only_without_others: false,
    pause_school_holidays: false, pause_public_holidays: false, counts_as_work: false,
    periods: [], blocks: [], items: [],
  };
  const pauses = { pause_school_holidays: true, pause_public_holidays: true };
  if (id === 'school') return { ...base, ...pauses, category: 'school', kind: 'timetable', periods: periodsFrom(SCHOOL_PERIODS) };
  if (id === 'university') return { ...base, category: 'university', pause_public_holidays: true };
  if (id === 'vocational') return { ...base, ...pauses, category: 'vocational', counts_as_work: true, items: everyWeekday([1, 2, 3, 4, 5], '08:00', '15:00', title) };
  if (id === 'work') return { ...base, category: 'work', pause_public_holidays: true, counts_as_work: true, items: everyWeekday([1, 2, 3, 4, 5], '08:00', '16:30', title) };
  if (id === 'self_employed') return { ...base, category: 'self_employed', pause_public_holidays: true, counts_as_work: true, items: everyWeekday([1, 2, 3, 4], '09:00', '13:00', title) };
  if (id === 'club') return { ...base, ...pauses, category: 'club', items: everyWeekday([2], '17:00', '18:30', title) };
  return base;
}

// ---------------------------------------------------------------------------
// The lesson grid
// ---------------------------------------------------------------------------

const inCell = (item: PlanItem, weekday: number, period: number) => !item.date && item.weekday === weekday && item.period === period;

/** The lesson shown in a cell of week `week`: its own, else one of every week. */
export function cellItem(plan: Plan, week: number, weekday: number, period: number): PlanItem | null {
  const own = plan.items.find((item) => inCell(item, weekday, period) && item.week_index === week);
  return own ?? plan.items.find((item) => inCell(item, weekday, period) && item.week_index === null) ?? null;
}

/** A lesson of every week becomes one per week, so one week can differ; week A keeps the id. */
function splitEveryWeek(plan: Plan, item: PlanItem): PlanItem[] {
  if (item.week_index !== null || plan.weeks < 2) return plan.items;
  const copies = Array.from({ length: plan.weeks }, (_, week) => ({ ...item, week_index: week, ...(week ? { id: undefined } : {}) }));
  return plan.items.flatMap((other) => (other === item ? copies : [other]));
}

/** Puts a subject into a cell, or empties it (null). Another subject takes its own usual room. */
export function setCell(plan: Plan, week: number, weekday: number, period: number, subjectId: number | null): Plan {
  let target = cellItem(plan, week, weekday, period);
  if (target && target.subject_id === subjectId && subjectId !== null) return plan;
  let items = plan.items;
  if (target) {
    items = splitEveryWeek(plan, target);
    target = cellItem({ ...plan, items }, week, weekday, period);
    if (subjectId === null) return { ...plan, items: items.filter((item) => item !== target) };
    return { ...plan, items: items.map((item) => (item === target ? { ...item, subject_id: subjectId, title: null, room: null, teacher: null, color: null } : item)) };
  }
  if (subjectId === null) return plan;
  return { ...plan, items: [...items, blankItem({ week_index: plan.weeks > 1 ? week : null, weekday, period, subject_id: subjectId })] };
}

/** The room of one lesson; null = the subject's usual room again. */
export function setCellRoom(plan: Plan, week: number, weekday: number, period: number, room: string | null): Plan {
  const target = cellItem(plan, week, weekday, period);
  if (!target || (target.room ?? null) === room) return plan;
  const items = splitEveryWeek(plan, target);
  const own = cellItem({ ...plan, items }, week, weekday, period);
  return { ...plan, items: items.map((item) => (item === own ? { ...item, room } : item)) };
}

/** Week `week` gets the lessons of week A; a lesson in the same cell keeps its id (and its single-day changes). */
export function copyWeekA(plan: Plan, week: number): Plan {
  if (week < 1 || week >= plan.weeks) return plan;
  const replaced = plan.items.filter((item) => !item.date && item.week_index === week);
  const copies = plan.items.filter((item) => !item.date && item.week_index === 0).map((item) => {
    const before = replaced.find((other) => other.weekday === item.weekday && other.period === item.period && other.start_time === item.start_time);
    return { ...item, week_index: week, id: before?.id };
  });
  return { ...plan, items: [...plan.items.filter((item) => !replaced.includes(item)), ...copies] };
}

/** One to eight weeks. A new week starts as a copy of week A; what stood in a dropped week goes. */
export function setWeeks(plan: Plan, weeks: number): Plan {
  const next = Math.min(MAX_WEEKS, Math.max(1, Math.round(weeks)));
  if (next === plan.weeks) return plan;
  let items = plan.items.filter((item) => item.week_index === null || item.week_index < next);
  if (next === 1) items = items.map((item) => (item.week_index === null ? item : { ...item, week_index: null }));
  else if (next > plan.weeks && plan.weeks > 1) {
    const first = items.filter((item) => item.week_index === 0);
    for (let week = plan.weeks; week < next; week += 1) items = [...items, ...first.map((item) => ({ ...item, week_index: week, id: undefined }))];
  }
  return { ...plan, weeks: next, items };
}

/** Lessons that would go with a smaller number of weeks. */
export const itemsBeyondWeeks = (plan: Plan, weeks: number) => plan.items.filter((item) => item.week_index !== null && item.week_index >= Math.max(1, weeks)).length;

/** "This week is week A": moves the anchor on by one week of the rotation (with two weeks: swaps A and B). */
export const shiftWeeks = (plan: Plan): Plan => ({ ...plan, anchor_date: addLocalDays(mondayOf(plan.anchor_date), -7) });

/** New lesson times; lessons of a period that is gone go with it. */
export function setPeriods(plan: Plan, periods: Period[]): Plan {
  const numbers = new Set(periods.map((period) => period.number));
  return { ...plan, periods, items: plan.items.filter((item) => item.period === null || numbers.has(item.period)) };
}

export const lessonsBeyondPeriods = (plan: Plan, count: number) => plan.items.filter((item) => item.period !== null && item.period > count).length;

/** The weekdays the grid shows: Monday to Friday, the weekend when asked for or when something stands there. */
export function gridWeekdays(plan: Plan, extra: { saturday?: boolean; sunday?: boolean } = {}) {
  const used = new Set(plan.items.map((item) => item.weekday));
  return [1, 2, 3, 4, 5, ...(extra.saturday || used.has(6) ? [6] : []), ...(extra.sunday || used.has(7) ? [7] : [])];
}

// ---------------------------------------------------------------------------
// Appointments with their own times: one row in the editor stands for the same appointment on several days.
// ---------------------------------------------------------------------------

export interface Appointment {
  key: string;
  title: string | null;
  subject_id: number | null;
  label: string | null;
  room: string | null;
  teacher: string | null;
  color: string | null;
  start_time: string;
  end_time: string;
  week_index: number | null;
  weekdays: number[];
  dates: string[];
}

const appointmentKey = (item: PlanItem) => JSON.stringify([item.date ? 1 : 0, item.week_index, item.start_time, item.end_time, item.title, item.subject_id, item.label, item.room, item.teacher, item.color]);

/** The appointments of a plan by weekday, then start; one-off dates last. */
export function appointments(plan: Plan): Appointment[] {
  const byKey = new Map<string, Appointment>();
  for (const item of plan.items) {
    const key = appointmentKey(item);
    let entry = byKey.get(key);
    if (!entry) {
      entry = {
        key, title: item.title, subject_id: item.subject_id, label: item.label, room: item.room, teacher: item.teacher, color: item.color,
        start_time: item.start_time ?? '', end_time: item.end_time ?? '', week_index: item.week_index, weekdays: [], dates: [],
      };
      byKey.set(key, entry);
    }
    if (item.date) entry.dates.push(item.date);
    else if (item.weekday !== null) entry.weekdays.push(item.weekday);
  }
  const order = (entry: Appointment) => `${entry.dates.length ? '9' : Math.min(...entry.weekdays, 8)} ${entry.start_time}`;
  return [...byKey.values()]
    .map((entry) => ({ ...entry, weekdays: entry.weekdays.sort((a, b) => a - b), dates: entry.dates.sort() }))
    .sort((a, b) => order(a).localeCompare(order(b)));
}

export type AppointmentDraft = Omit<Appointment, 'key'>;

/**
 * Writes an appointment in place of the one with `key` (null = a new one; `next` null = delete). A day it already
 * had keeps its item id, so single-day changes of that day stay.
 */
export function setAppointment(plan: Plan, key: string | null, next: AppointmentDraft | null): Plan {
  const before = key === null ? [] : plan.items.filter((item) => appointmentKey(item) === key);
  const others = plan.items.filter((item) => !before.includes(item));
  if (!next) return { ...plan, items: others };
  const free = [...before];
  const take = (match: (item: PlanItem) => boolean) => {
    const at = free.findIndex(match);
    return at < 0 ? undefined : free.splice(at, 1)[0].id;
  };
  const common = {
    title: next.title, subject_id: next.subject_id, label: next.label, room: next.room, teacher: next.teacher, color: next.color,
    start_time: next.start_time, end_time: next.end_time, week_index: next.dates.length ? null : next.week_index,
  };
  const made = next.dates.length
    ? [...new Set(next.dates)].map((date) => blankItem({ ...common, date, id: take((item) => item.date === date) }))
    : next.weekdays.map((weekday) => blankItem({ ...common, weekday, id: take((item) => item.weekday === weekday) }));
  return { ...plan, items: [...others, ...made] };
}

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------

const without = (item: object) => Object.fromEntries(Object.entries(item).filter(([, value]) => value !== null && value !== undefined));

/** An item as the API takes it: only what is set. */
const itemBody = (item: PlanItem) => without(item);

/** The body of POST /plans and PUT /plans/:id (the latter with `revision`). */
export function planBody(plan: Plan) {
  return {
    name: plan.name.trim(), category: plan.category, kind: plan.kind, weeks: plan.weeks, anchor_date: plan.anchor_date,
    valid_from: plan.valid_from, valid_until: plan.valid_until, active: plan.active,
    only_without_others: plan.only_without_others, pause_school_holidays: plan.pause_school_holidays,
    pause_public_holidays: plan.pause_public_holidays, counts_as_work: plan.counts_as_work,
    periods: plan.periods.map(({ number, start_time, end_time }) => ({ number, start_time, end_time })),
    blocks: plan.blocks.map(({ from, to }) => ({ from, to })),
    items: plan.items.map(itemBody),
  };
}

const scheduleOf = (plan: Plan) => JSON.stringify([
  plan.weeks, mondayOf(plan.anchor_date), plan.periods.map((p) => [p.number, p.start_time, p.end_time]),
  plan.items.map((item) => JSON.stringify(without({ ...item, id: undefined }))).sort(),
]);

export const isChanged = (a: Plan, b: Plan) => JSON.stringify(planBody(a)) !== JSON.stringify(planBody(b));

/** A plan that already applies: a change to its lessons asks from when. */
function isRunning(plan: Plan, today: string) {
  return Boolean(plan.id) && plan.active && plan.items.length > 0
    && (!plan.valid_from || plan.valid_from <= today) && (!plan.valid_until || plan.valid_until >= today);
}

export const needsFrom = (before: Plan, after: Plan, today: string) => isRunning(before, today) && scheduleOf(before) !== scheduleOf(after);

/** Lessons or appointments of one week: of every week and of week A. */
export const itemsPerWeek = (plan: Pick<Plan, 'items'>) => plan.items.filter((item) => !item.date && !item.week_index).length;

/** Whether two versions differ in the times, lessons or weeks, not only in their name or switches. */
export const scheduleChanged = (a: Plan, b: Plan) => scheduleOf(a) !== scheduleOf(b);

// ---------------------------------------------------------------------------
// A series: one plan that was changed "from a date on" lives in several parts
// ---------------------------------------------------------------------------

export interface Series {
  /** The part that applies today, else the next one. */
  current: Plan;
  /** The parts after it, in order. */
  later: Plan[];
}

const startOf = (plan: Plan) => plan.valid_from ?? '';

/** The plans of one person as series, ended parts left out. */
export function seriesOf(plans: Plan[], today: string): Series[] {
  const bySeries = new Map<number, Plan[]>();
  for (const plan of plans) {
    if (plan.valid_until && plan.valid_until < today) continue;
    const key = plan.series_id ?? plan.id!;
    bySeries.set(key, [...(bySeries.get(key) ?? []), plan]);
  }
  return [...bySeries.values()].map((parts) => {
    const [current, ...later] = parts.sort((a, b) => startOf(a).localeCompare(startOf(b)));
    return { current, later };
  });
}

/** The Mondays "from when" offers: this week and the next, as far as the plan still runs then. */
export function fromChoices(before: Plan, today: string) {
  const thisWeek = mondayOf(today);
  return [thisWeek, addLocalDays(thisWeek, 7)].filter((monday) => (!before.valid_until || monday <= before.valid_until) && (!before.valid_from || monday > before.valid_from));
}
