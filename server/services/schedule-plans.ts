/**
 * Module: schedule plans, resolved at read time
 * Purpose: what a plan puts on a day (lesson grid or own times), its day
 *          changes, and own times of an override or extra. Read by
 *          scheduleData() (services/schedule.js), so every reader of the
 *          schedule gets the same answer, and by the plan routes.
 *          Nothing is materialised: like a rotation, a plan is a rule.
 * Dependencies: services/holidays.js (pauses), the caller's connection.
 */
import { shiftDateKey } from '../utils/timezone.js';
import { sqlInList } from '../utils/sql-in-list.ts';
import { getForRange } from './holidays.js';
import { cyclePosition } from './schedule-cycle.ts';
import type { Database } from '../authorize/index.ts';

/** A row as SQLite answers it, or a lesson built from rows. */
type Row = Record<string, any>;

/** Colour of a lesson without its own or a subject colour. */
const PLAN_COLOR_DEFAULT = '#0891B2';

/** ISO weekday of a date key, 1 = Monday. */
export const isoWeekday = (dateKey: string): number => new Date(`${dateKey}T00:00:00Z`).getUTCDay() || 7;
export const mondayOf = (dateKey: string): string => shiftDateKey(dateKey, 1 - isoWeekday(dateKey));

/** Which week of the plan a date is in (0 = A): the day of a cycle of `weeks * 7` days from the anchor's Monday. */
function weekIndexOf(plan: Row, dateKey: string): number {
  return Math.floor(cyclePosition(mondayOf(plan.anchor_date), plan.weeks * 7, dateKey)! / 7);
}

/** Whether the item's weekday, week or date falls on this day (validity and pauses aside). */
export function itemOccursOn(plan: Row, item: Row, dateKey: string): boolean {
  if (item.date) return item.date === dateKey;
  return item.weekday === isoWeekday(dateKey) && (item.week_index == null || item.week_index === weekIndexOf(plan, dateKey));
}

/** Inside the validity and, where the plan has blocks, inside one of them. */
export function insideValidity(plan: Row, blocks: Row[], dateKey: string): boolean {
  if (plan.valid_from && dateKey < plan.valid_from) return false;
  if (plan.valid_until && dateKey > plan.valid_until) return false;
  return !blocks.length || blocks.some((block) => block.date_from <= dateKey && dateKey <= block.date_to);
}

function grouped(rows: Row[], key: string) {
  const map = new Map<number, Row[]>();
  for (const row of rows) {
    if (map.has(row[key])) map.get(row[key])!.push(row);
    else map.set(row[key], [row]);
  }
  return map;
}

const byId = (rows: Row[]) => new Map<number, Row>(rows.map((row) => [row.id, row]));

function rowsIn(db: Database, sql: string, ids: number[], ...args: unknown[]): Row[] {
  if (!ids.length) return [];
  const list = sqlInList(ids);
  return db.prepare(sql.replace('@ids', list.sql)).all(list.param, ...args) as Row[];
}

/** A test for "is this day a holiday of that kind", for the household's own region. */
function holidayTest(db: Database, from: string, to: string, plans: Row[]): (type: string, dateKey: string) => boolean {
  if (!plans.some((plan) => plan.pause_public_holidays || plan.pause_school_holidays)) return () => false;
  const ranges = getForRange(db, from, to, { primaryOnly: true });
  return (type: string, dateKey: string) => ranges.some((range) => range.type === type && range.start_date <= dateKey && dateKey <= range.end_date);
}

/**
 * What the lesson of a stored day change shows when it takes place, or null where
 * it has no times. A cancelled one is read as taking place: what it keeps must
 * come back looking the same.
 */
export function lessonShown(db: Database, changeId: number): { room: string | null; color: string } | null {
  const change = db.prepare('SELECT * FROM schedule_day_changes WHERE id = ?').get(changeId) as Row;
  const item = db.prepare('SELECT * FROM schedule_plan_items WHERE id = ?').get(change.item_id) as Row;
  const plan = db.prepare('SELECT * FROM schedule_plans WHERE id = ?').get(item.plan_id) as Row;
  const periods = new Map((db.prepare('SELECT * FROM schedule_plan_periods WHERE plan_id = ?').all(plan.id) as Row[]).map((row) => [row.number, row]));
  const subjects = byId(db.prepare('SELECT * FROM schedule_subjects WHERE user_id = ?').all(plan.user_id) as Row[]);
  const entry = lessonEntry({ plan, item, dateKey: change.date_key, change: { ...change, cancelled: 0 }, periods, subjects });
  return entry && { room: entry.lesson.room, color: entry.shift_type.color };
}

/**
 * The effective lesson of one item on one day.
 * @returns null when the item has no clock times (its period is gone)
 */
function lessonEntry({ plan, item, dateKey, change, periods, subjects }: {
  plan: Row; item: Row; dateKey: string; change: Row | undefined; periods: Map<number, Row>; subjects: Map<number, Row>;
}): Row | null {
  const period = item.period == null ? null : periods.get(item.period);
  const planned = {
    subject_id: item.subject_id,
    short: item.title ? null : subjects.get(item.subject_id)?.short_name ?? null,
    name: item.title ?? subjects.get(item.subject_id)?.name ?? '',
    room: item.room ?? subjects.get(item.subject_id)?.room ?? null,
    teacher: item.teacher ?? subjects.get(item.subject_id)?.teacher ?? null,
    color: item.color ?? subjects.get(item.subject_id)?.color ?? PLAN_COLOR_DEFAULT,
    start_time: item.start_time ?? period?.start_time ?? null,
    end_time: item.end_time ?? period?.end_time ?? null,
  };
  if (!planned.start_time || !planned.end_time) return null;

  const now = { ...planned };
  if (change && !change.cancelled) {
    const subject = change.subject_id == null ? null : subjects.get(change.subject_id);
    if (subject) {
      now.subject_id = subject.id;
      now.name = change.title ?? subject.name;
      now.short = change.title ? null : subject.short_name;
      now.color = subject.color ?? planned.color;
      now.teacher = change.teacher ?? subject.teacher;
      now.room = change.room ?? item.room ?? subject.room;
    } else if (change.title) {
      now.subject_id = null;
      now.name = change.title;
      now.short = null;
      now.teacher = change.teacher;
      now.room = change.room ?? planned.room;
    } else {
      now.teacher = change.teacher ?? planned.teacher;
      now.room = change.room ?? planned.room;
    }
    now.start_time = change.start_time ?? planned.start_time;
    now.end_time = change.end_time ?? planned.end_time;
    if (change.kept_color) now.color = change.kept_color;
    if (change.kept_no_room) now.room = null;
  }

  const entry: Row = {
    user_id: plan.user_id,
    date_key: dateKey,
    source: 'plan',
    plan_id: plan.id,
    plan_item_id: item.id,
    shift_type_id: null,
    note: change?.note ?? null,
    is_free: false,
    counts_as_work: Boolean(plan.counts_as_work),
    cancelled: Boolean(change?.cancelled),
    change: change ? {
      id: change.id, cancelled: Boolean(change.cancelled), subject_id: change.subject_id, title: change.title,
      room: change.room, teacher: change.teacher, start_time: change.start_time, end_time: change.end_time, note: change.note,
    } : null,
    plan: { name: plan.name, category: plan.category, kind: plan.kind },
    lesson: {
      subject_id: now.subject_id, title: now.name, label: item.label, room: now.room, teacher: now.teacher,
      period: item.period, week_index: item.week_index,
    },
    // The shape of a shift type, so every reader of entries can draw a lesson.
    shift_type: {
      id: null, name: now.name, short_code: now.short, start_time: now.start_time, end_time: now.end_time,
      color: now.color, icon: null, created_by: null, created_at: null, updated_at: null, fields: [],
    },
    crosses_midnight: now.end_time <= now.start_time,
    field_values: {},
  };
  if (change) {
    entry.original = { name: planned.name, room: planned.room, teacher: planned.teacher, start_time: planned.start_time, end_time: planned.end_time };
  }
  return entry;
}

/**
 * The plan entries of several people in a date range.
 *
 * `taken(userId, dateKey)` says what else the day already holds:
 * `'override'` (the whole day is replaced), `'shift'` (a rotation shift) or
 * null. A plan with `only_without_others` applies only on a day without a
 * rotation shift and without a lesson of a plan that lacks that switch.
 *
 * With `hidden`, a day that an override replaces is resolved as if it were not
 * there, and each plan that would have had an entry is noted: `below` says
 * whether a rotation shift lies under the override.
 *
 * @returns per user, ordered by date
 */
export function planEntries(
  db: Database, from: string, to: string, userIds: number[], days: string[], taken: (userId: number, dateKey: string) => 'override' | 'shift' | null,
  hidden?: { below: (userId: number, dateKey: string) => boolean; days: Row[] },
): Map<number, Row[]> {
  const result = new Map<number, Row[]>();
  const plans = rowsIn(db, `SELECT * FROM schedule_plans WHERE user_id IN (@ids) AND active = 1
    AND (valid_from IS NULL OR valid_from <= ?) AND (valid_until IS NULL OR valid_until >= ?) ORDER BY user_id, id`, userIds, to, from);
  if (!plans.length) return result;
  const planIds = plans.map((plan) => plan.id);
  const blocks = grouped(rowsIn(db, 'SELECT * FROM schedule_plan_blocks WHERE plan_id IN (@ids)', planIds), 'plan_id');
  const periods = grouped(rowsIn(db, 'SELECT * FROM schedule_plan_periods WHERE plan_id IN (@ids)', planIds), 'plan_id');
  const items = rowsIn(db, 'SELECT * FROM schedule_plan_items WHERE plan_id IN (@ids) ORDER BY id', planIds);
  const itemsByPlan = grouped(items, 'plan_id');
  const changes = new Map(rowsIn(db, 'SELECT * FROM schedule_day_changes WHERE item_id IN (@ids) AND date_key BETWEEN ? AND ?', items.map((item) => item.id), from, to)
    .map((change) => [`${change.item_id}:${change.date_key}`, change]));
  const subjects = byId(rowsIn(db, 'SELECT * FROM schedule_subjects WHERE user_id IN (@ids)', userIds));
  const isHoliday = holidayTest(db, from, to, plans);

  for (const [userId, userPlans] of grouped(plans, 'user_id')) {
    const prepared = userPlans.map((plan) => ({
      plan,
      blocks: blocks.get(plan.id) ?? [],
      items: itemsByPlan.get(plan.id) ?? [],
      periods: new Map((periods.get(plan.id) ?? []).map((row) => [row.number, row])),
    }));
    const entries: Row[] = [];
    for (const dateKey of days) {
      let held = taken(userId, dateKey);
      const replaced = held === 'override';
      if (replaced && !hidden) continue;
      if (replaced) held = hidden!.below(userId, dateKey) ? 'shift' : null;
      const lessonsOf = ({ plan, blocks: planBlocks, items: planItems, periods: planPeriods }: typeof prepared[number]): Row[] => {
        if (!insideValidity(plan, planBlocks, dateKey)) return [];
        if (plan.pause_public_holidays && isHoliday('public', dateKey)) return [];
        if (plan.pause_school_holidays && isHoliday('school', dateKey)) return [];
        return planItems.filter((item) => itemOccursOn(plan, item, dateKey))
          .map((item) => lessonEntry({ plan, item, dateKey, change: changes.get(`${item.id}:${dateKey}`), periods: planPeriods, subjects }))
          .filter((entry): entry is Row => entry !== null);
      };
      const regular = prepared.filter((p) => !p.plan.only_without_others).flatMap(lessonsOf);
      const fillIn = held === 'shift' || regular.length ? [] : prepared.filter((p) => p.plan.only_without_others).flatMap(lessonsOf);
      if (!replaced) entries.push(...regular, ...fillIn);
      else {
        for (const entry of new Map([...regular, ...fillIn].map((row) => [row.plan_id, row])).values()) {
          hidden!.days.push({ user_id: userId, plan_id: entry.plan_id, date_key: dateKey, category: entry.plan.category, kind: entry.plan.kind });
        }
      }
    }
    if (entries.length) result.set(userId, entries);
  }
  return result;
}

