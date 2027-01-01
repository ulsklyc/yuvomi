/**
 * Module: schedule API for plans, subjects, day changes and the conversion
 * Purpose: the write and read routes beside the rotations (routes/schedule.js).
 *          What a plan puts on a day is resolved in services/schedule-plans.ts;
 *          these routes only store the rules. Same rights as rotations: own
 *          data, an administrator for anyone.
 * Dependencies: services/schedule-plans.ts, services/schedule-reminders.js,
 *          routes/schedule.js (owner rules).
 */
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';
import { validateRequest } from '../api/validate-request.ts';
import * as db from '../db.js';
import { withTx } from '../db/tx.ts';
import { collectErrors, date, id } from '../api/formats.ts';
import { isAdminRequest } from '../middleware/require-admin.js';
import { createLogger } from '../logger.js';
import { daysBetweenDateKeys, shiftDateKey, todayKey } from '../utils/timezone.js';
import { sqlInList } from '../utils/sql-in-list.ts';
import { nonMemberMessage } from '../services/household-members.js';
import { syncScheduleRemindersForUser } from '../services/schedule-reminders.js';
import { fieldValuesFor, fieldsForShiftTypes } from '../services/schedule.js';
import { insideValidity, isoWeekday, itemOccursOn, lessonShown, mondayOf } from '../services/schedule-plans.ts';
import { MAX_PLANS_PER_PERSON, MAX_PLAN_ITEMS, MAX_PLAN_PERIODS, MAX_PLAN_TEXT, MAX_PLAN_WEEKS, MAX_DAY_CHANGES } from '../services/schedule-fields.js';
import { rejectedScheduleOwner, refuseForeignOwner, RANGE_REVERSED_MESSAGE } from './schedule.js';

type Row = Record<string, any>;
type Database = ReturnType<typeof db.get>;

const router = express.Router();
const log = createLogger('Schedule');
const actorId = (req: any) => req.authUserId || req.session?.userId;
const mineOrAdmin = (req: any, userId: number) => isAdminRequest(req) || actorId(req) === userId;
const fail = (res: any, code: number, error: string, extra: Row = {}) => res.status(code).json({ error, code, ...extra });
const userExists = (database: Database, value: unknown) => !!database.prepare('SELECT 1 FROM users WHERE id = ?').get(value);

/** A refusal found while reading a body: thrown, answered as it says. */
class Refusal extends Error {
  status: number;
  why: string | null;
  text: string;
  data: unknown;
  constructor(status: number, why: string | null, text: string, data?: unknown) {
    super(text);
    this.text = text;
    this.status = status;
    this.why = why;
    this.data = data;
  }
}
/** `data` is what the caller needs to show how things stand now (a 409). */
export const refuse = (why: string | null, message: string, status = 400, data?: unknown): never => { throw new Refusal(status, why, message, data); };

/** Runs a handler and turns a Refusal into its answer. */
export const answering = (handler: (req: any, res: any, database: Database) => unknown) => (req: any, res: any) => {
  try {
    return handler(req, res, db.get());
  } catch (err) {
    if (err instanceof Refusal) return fail(res, err.status, err.text, { ...(err.why ? { reason: err.why } : {}), ...(err.data === undefined ? {} : { data: err.data }) });
    throw err;
  }
};

function resyncQuietly(database: Database, userId: number) {
  try { syncScheduleRemindersForUser(database, userId); }
  catch (err) { log.error('Error resyncing schedule reminders after a plan write:', err instanceof Error ? err.message : err); }
}

/** Trimmed text, or null for none. */
const textOrNull = (value: unknown): string | null => (value == null ? null : String(value).trim() || null);
const requiredName = (value: unknown): string => textOrNull(value) ?? refuse(null, 'name is required.');

/** A real calendar day, or null for none. */
function dayOrNull(value: unknown, field: string): string | null {
  const parsed = date(value, field);
  if (parsed.error) refuse(null, parsed.error);
  return parsed.value || null;
}
const requiredDay = (value: unknown, field: string): string => dayOrNull(value, field) ?? refuse(null, `${field} is required.`);

function pathId(req: any, name = 'id'): number {
  const parsed = id(req.params[name], name);
  if (parsed.error) refuse(null, parsed.error);
  return parsed.value!;
}

/** The owner a create names: the body's `user_id` or the caller, a household member. */
function newOwner(req: any, database: Database): number {
  const user = id(req.body?.user_id ?? actorId(req), 'user_id');
  if (user.error) refuse(null, collectErrors([user]).join(' '));
  if (!userExists(database, user.value)) refuse(null, 'user_id does not exist.');
  if (rejectedScheduleOwner(database, user.value)) refuse(null, nonMemberMessage([user.value!]));
  return user.value!;
}

/** `?user_id=` of a list, or null for everyone. */
function listedUser(req: any, database: Database): number | null {
  if (req.query.user_id == null) return null;
  const user = id(req.query.user_id, 'user_id');
  if (user.error) refuse(null, user.error);
  if (!userExists(database, user.value)) refuse(null, 'User not found.', 404);
  return user.value;
}

// ---------------------------------------------------------------- subjects

const SUBJECT_COLUMNS = 'id, user_id, name, short_name, room, teacher, color';
const subjectById = (database: Database, key: unknown) => database.prepare(`SELECT ${SUBJECT_COLUMNS} FROM schedule_subjects WHERE id = ?`).get(key) as Row | undefined;
const subjectsOf = (database: Database, userId: number) => database.prepare(`SELECT ${SUBJECT_COLUMNS} FROM schedule_subjects WHERE user_id = ? ORDER BY name COLLATE NOCASE, id`).all(userId) as Row[];
const sameName = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();

function ownSubject(req: any, database: Database): Row {
  const subject = subjectById(database, pathId(req)) ?? refuse('schedule_subject_not_found', 'Subject not found.', 404);
  if (!mineOrAdmin(req, subject.user_id)) refuse(null, 'Forbidden.', 403);
  return subject;
}

function assertFreeSubjectName(database: Database, userId: number, name: string, ownId: number | null = null) {
  if (subjectsOf(database, userId).some((row) => row.id !== ownId && sameName(row.name, name))) {
    refuse('schedule_subject_name_taken', 'A subject with this name exists.', 409);
  }
}

router.get('/subjects', validateRequest(), answering((req, res, database) => {
  const user = listedUser(req, database);
  const rows = user
    ? subjectsOf(database, user)
    : database.prepare(`SELECT ${SUBJECT_COLUMNS} FROM schedule_subjects ORDER BY user_id, name COLLATE NOCASE, id`).all();
  res.json({ data: rows });
}));

router.post('/subjects', refuseForeignOwner('body'), validateRequest(), answering((req, res, database) => {
  const user = newOwner(req, database);
  const name = requiredName(req.body.name);
  assertFreeSubjectName(database, user, name);
  const result = database.prepare('INSERT INTO schedule_subjects (user_id, name, short_name, room, teacher, color) VALUES (?, ?, ?, ?, ?, ?)')
    .run(user, name, textOrNull(req.body.short_name), textOrNull(req.body.room), textOrNull(req.body.teacher), req.body.color || null);
  res.status(201).json({ data: subjectById(database, result.lastInsertRowid) });
}));

router.put('/subjects/:id', validateRequest(), answering((req, res, database) => {
  const old = ownSubject(req, database);
  const body = req.body ?? {};
  const name = body.name === undefined ? old.name : requiredName(body.name);
  assertFreeSubjectName(database, old.user_id, name, old.id);
  const kept = (key: string) => (body[key] === undefined ? old[key] : textOrNull(body[key]));
  database.prepare('UPDATE schedule_subjects SET name = ?, short_name = ?, room = ?, teacher = ?, color = ? WHERE id = ?')
    .run(name, kept('short_name'), kept('room'), kept('teacher'), kept('color'), old.id);
  res.json({ data: subjectById(database, old.id) });
}));

router.delete('/subjects/:id', validateRequest(), answering((req, res, database) => {
  const subject = ownSubject(req, database);
  // For an undo: take back what nothing has come to use.
  if (req.query.only_unused && database.prepare(`SELECT 1 FROM schedule_plan_items WHERE subject_id = @id
      UNION ALL SELECT 1 FROM schedule_day_changes WHERE subject_id = @id`).get({ id: subject.id })) {
    refuse('schedule_subject_in_use', 'The subject is in use.', 409);
  }
  withTx(database, () => {
    database.prepare(`UPDATE schedule_plans SET revision = revision + 1 WHERE id IN (
      SELECT plan_id FROM schedule_plan_items WHERE subject_id = @id
      UNION SELECT i.plan_id FROM schedule_day_changes c JOIN schedule_plan_items i ON i.id = c.item_id WHERE c.subject_id = @id)`).run({ id: subject.id });
    const changed = database.prepare(`SELECT c.id FROM schedule_day_changes c JOIN schedule_plan_items i ON i.id = c.item_id
      WHERE c.subject_id = @id OR i.subject_id = @id`).all({ id: subject.id }) as Row[];
    const shown = changed.map((change) => ({ id: change.id, before: lessonShown(database, change.id) }));
    // Lessons keep what they showed: the name becomes the title. Day changes
    // first, while the items still say whether they have a room of their own.
    database.prepare(`UPDATE schedule_day_changes SET title = COALESCE(title, @name), teacher = COALESCE(teacher, @teacher),
      room = COALESCE(room, (SELECT CASE WHEN i.room IS NULL THEN @room END FROM schedule_plan_items i WHERE i.id = item_id))
      WHERE subject_id = @id`).run({ id: subject.id, name: subject.name, teacher: subject.teacher, room: subject.room });
    database.prepare(`UPDATE schedule_plan_items SET title = COALESCE(title, @name), room = COALESCE(room, @room),
      teacher = COALESCE(teacher, @teacher), color = COALESCE(color, @color) WHERE subject_id = @id`)
      .run({ id: subject.id, name: subject.name, room: subject.room, teacher: subject.teacher, color: subject.color });
    database.prepare('DELETE FROM schedule_subjects WHERE id = ?').run(subject.id);
    for (const { id: changeId, before } of shown) {
      const after = lessonShown(database, changeId);
      if (!before || !after) continue;
      if (after.color !== before.color) database.prepare('UPDATE schedule_day_changes SET kept_color = ? WHERE id = ?').run(before.color, changeId);
      if (after.room === before.room) continue;
      if (before.room == null) database.prepare('UPDATE schedule_day_changes SET kept_no_room = 1 WHERE id = ?').run(changeId);
      else database.prepare('UPDATE schedule_day_changes SET room = ? WHERE id = ?').run(before.room, changeId);
    }
  });
  res.status(204).end();
}));

// ---------------------------------------------------------------- plans

const SWITCHES = ['active', 'only_without_others', 'pause_school_holidays', 'pause_public_holidays', 'counts_as_work'];
const WORK_CATEGORIES = new Set(['work', 'vocational', 'self_employed']);
const ITEM_COLUMNS = ['week_index', 'weekday', 'date', 'period', 'start_time', 'end_time', 'subject_id', 'title', 'label', 'room', 'teacher', 'color'];
/** Named placeholders for a column list. */
const named = (columns: string[]) => columns.map((column) => `@${column}`).join(', ');
const PLAN_COLUMNS = ['user_id', 'series_id', 'source_pattern_id', 'name', 'category', 'kind', 'weeks', 'anchor_date', 'valid_from', 'valid_until', ...SWITCHES];

/** A plan as stored, its periods, blocks and items in the shape the API speaks. */
function loadPlan(database: Database, row: Row): Row {
  const plan: Row = { ...row };
  for (const key of SWITCHES) plan[key] = Boolean(row[key]);
  plan.periods = database.prepare('SELECT number, start_time, end_time FROM schedule_plan_periods WHERE plan_id = ? ORDER BY number').all(row.id);
  plan.blocks = database.prepare('SELECT date_from AS "from", date_to AS "to" FROM schedule_plan_blocks WHERE plan_id = ? ORDER BY date_from, id').all(row.id);
  plan.items = database.prepare(`SELECT id, ${ITEM_COLUMNS.join(', ')} FROM schedule_plan_items WHERE plan_id = ? ORDER BY week_index, weekday, date, period, start_time, id`).all(row.id);
  return plan;
}
const planRow = (database: Database, key: unknown) => database.prepare('SELECT * FROM schedule_plans WHERE id = ?').get(key) as Row | undefined;
const planById = (database: Database, key: unknown) => loadPlan(database, planRow(database, key)!);

function ownPlan(req: any, database: Database): Row {
  const row = planRow(database, pathId(req)) ?? refuse('schedule_plan_not_found', 'Plan not found.', 404);
  if (!mineOrAdmin(req, row.user_id)) refuse(null, 'Forbidden.', 403);
  return loadPlan(database, row);
}

function periodsFrom(list: Row[]) {
  const numbers = new Set();
  return list.map((row) => {
    if (numbers.has(row.number)) refuse('schedule_plan_period_duplicate', `Period ${row.number} is named twice.`);
    numbers.add(row.number);
    return { number: row.number, start_time: row.start_time, end_time: row.end_time };
  });
}

function blocksFrom(list: Row[]) {
  return list.map((row) => {
    const block = { from: requiredDay(row.from, 'blocks.from'), to: requiredDay(row.to, 'blocks.to') };
    if (block.from > block.to) refuse('range_reversed', RANGE_REVERSED_MESSAGE);
    return block;
  });
}

/** One item of a body: the fields as stored, `id` when it names a stored one. */
function itemFrom(row: Row) {
  const item: Row = { id: row.id ?? null };
  for (const key of ITEM_COLUMNS) item[key] = row[key] ?? null;
  item.date = dayOrNull(item.date, 'items.date');
  for (const key of ['title', 'label', 'room', 'teacher', 'color', 'start_time', 'end_time']) item[key] = textOrNull(item[key]);
  return item;
}

/** The rules between an item and its plan; the schema holds each field's own shape. */
function assertItem(plan: Row, item: Row, periodNumbers: Set<number>, subjectIds: Set<number>) {
  const wrong = (message: string) => refuse('schedule_plan_invalid_item', message);
  if ((item.weekday == null) === (item.date == null)) wrong('An item names either a weekday or a date.');
  if (item.week_index != null && (item.date != null || item.week_index >= plan.weeks)) wrong('week_index does not fit the plan.');
  if ((item.start_time == null) !== (item.end_time == null)) wrong('start_time and end_time must be provided together.');
  if ((item.period == null) === (item.start_time == null)) wrong('An item names either a period or its own times.');
  if (item.period != null && plan.kind === 'times') wrong('A plan with own times has no periods.');
  if (item.period != null && !periodNumbers.has(item.period)) refuse('schedule_plan_period_missing', `The plan has no period ${item.period}.`);
  if (item.subject_id == null && item.title == null) wrong('An item needs a subject or a title.');
  if (item.subject_id != null && !subjectIds.has(item.subject_id)) refuse('schedule_subject_not_found', 'subject_id does not exist.');
}

/**
 * A one-off the write adds or moves must be a day the plan can apply, and one
 * that a split would leave behind must not be silently lost.
 */
function assertOneOffDates(plan: Row, old: Row | null, effectiveFrom: string | null) {
  const stored = new Map<number, Row>((old?.items ?? []).map((item: Row) => [item.id, item]));
  const blocks = plan.blocks.map((block: Row) => ({ date_from: block.from, date_to: block.to }));
  for (const item of plan.items) {
    if (!item.date) continue;
    const before = stored.get(item.id);
    if (effectiveFrom && item.date < effectiveFrom && (!before || ITEM_COLUMNS.some((key) => before[key] !== item[key]))) {
      refuse('schedule_plan_date_before_effective', 'A one-off date before effective_from cannot be changed from that day on.');
    }
    if (before?.date === item.date) continue;
    if (!insideValidity(plan, blocks, item.date)) refuse('schedule_plan_date_outside', 'A one-off date lies outside the validity or the blocks of the plan.');
  }
}

/** Two parts of a series on the same day would show every lesson twice. */
function assertNoSeriesOverlap(database: Database, seriesId: number) {
  const parts = database.prepare("SELECT valid_from, valid_until FROM schedule_plans WHERE series_id = ? ORDER BY COALESCE(valid_from, ''), id").all(seriesId) as Row[];
  parts.forEach((part, index) => {
    const before = parts[index - 1];
    if (before && (before.valid_until == null || part.valid_from == null || part.valid_from <= before.valid_until)) {
      refuse('schedule_plan_series_overlap', 'Two parts of this plan would apply on the same days.');
    }
  });
}

/** The save names the revision it read; an older one writes nothing and learns how things stand. */
function assertRevision(database: Database, plan: Row, revision: unknown) {
  if (Number(revision) === plan.revision) return;
  const series = database.prepare("SELECT * FROM schedule_plans WHERE series_id = ? ORDER BY COALESCE(valid_from, ''), id").all(plan.series_id) as Row[];
  refuse('schedule_plan_changed', 'The plan was changed in the meantime.', 409, { plan, series: series.map((row) => loadPlan(database, row)) });
}

/**
 * The whole plan a write leaves: the stored one (or the defaults) with what the
 * body names. Throws a Refusal for anything that does not fit together.
 */
function planFrom(database: Database, body: Row, userId: number, old: Row | null = null, effectiveFrom: string | null = null): Row {
  const given = (key: string, fallback: unknown): any => (body[key] === undefined ? fallback : body[key]);
  const category = given('category', old?.category);
  const validFrom = body.valid_from === undefined ? old?.valid_from ?? null : dayOrNull(body.valid_from, 'valid_from');
  const validUntil = body.valid_until === undefined ? old?.valid_until ?? null : dayOrNull(body.valid_until, 'valid_until');
  if (validFrom && validUntil && validFrom > validUntil) refuse('range_reversed', RANGE_REVERSED_MESSAGE);
  const anchor = dayOrNull(body.anchor_date, 'anchor_date') ?? old?.anchor_date ?? validFrom ?? todayKey(database);
  const plan: Row = {
    user_id: userId,
    series_id: old?.series_id ?? null,
    source_pattern_id: old?.source_pattern_id ?? null,
    name: body.name === undefined && old ? old.name : requiredName(body.name),
    category,
    kind: given('kind', old?.kind ?? 'timetable'),
    weeks: given('weeks', old?.weeks ?? 1),
    anchor_date: mondayOf(anchor),
    valid_from: validFrom,
    valid_until: validUntil,
    active: given('active', old?.active ?? true),
    only_without_others: given('only_without_others', old?.only_without_others ?? false),
    pause_school_holidays: given('pause_school_holidays', old?.pause_school_holidays ?? false),
    pause_public_holidays: given('pause_public_holidays', old?.pause_public_holidays ?? false),
    counts_as_work: given('counts_as_work', old?.counts_as_work ?? WORK_CATEGORIES.has(category)),
    periods: body.periods === undefined ? old?.periods ?? [] : periodsFrom(body.periods),
    blocks: body.blocks === undefined ? old?.blocks ?? [] : blocksFrom(body.blocks),
    items: body.items === undefined ? old?.items ?? [] : body.items.map(itemFrom),
  };
  const periodNumbers = new Set<number>(plan.periods.map((row: Row) => row.number));
  const subjectIds = new Set<number>(subjectsOf(database, userId).map((row) => row.id));
  const stored = new Set((old?.items ?? []).map((item: Row) => item.id));
  const seen = new Set();
  for (const item of plan.items) {
    if (item.id != null) {
      if (!stored.has(item.id)) refuse('schedule_plan_item_not_found', 'An item id does not belong to this plan.');
      if (seen.has(item.id)) refuse('schedule_plan_invalid_item', 'An item id is named twice.');
      seen.add(item.id);
    }
    assertItem(plan, item, periodNumbers, subjectIds);
  }
  assertOneOffDates(plan, old, effectiveFrom);
  return plan;
}

const columnValue = (plan: Row, key: string) => (SWITCHES.includes(key) ? Number(plan[key]) : plan[key]);

function insertPlan(database: Database, plan: Row): number {
  const result = database.prepare(`INSERT INTO schedule_plans (${PLAN_COLUMNS.join(', ')}) VALUES (${named(PLAN_COLUMNS)})`)
    .run(Object.fromEntries(PLAN_COLUMNS.map((key) => [key, columnValue(plan, key)])));
  const planId = Number(result.lastInsertRowid);
  if (plan.series_id == null) database.prepare('UPDATE schedule_plans SET series_id = id WHERE id = ?').run(planId);
  return planId;
}

function updatePlanRow(database: Database, planId: number, plan: Row) {
  const columns = PLAN_COLUMNS.filter((key) => !['user_id', 'series_id', 'source_pattern_id'].includes(key));
  database.prepare(`UPDATE schedule_plans SET ${columns.map((key) => `${key} = @${key}`).join(', ')}, revision = revision + 1 WHERE id = @id`)
    .run({ id: planId, ...Object.fromEntries(columns.map((key) => [key, columnValue(plan, key)])) });
}

function replacePeriodsAndBlocks(database: Database, planId: number, plan: Row) {
  database.prepare('DELETE FROM schedule_plan_periods WHERE plan_id = ?').run(planId);
  database.prepare('DELETE FROM schedule_plan_blocks WHERE plan_id = ?').run(planId);
  const period = database.prepare('INSERT INTO schedule_plan_periods (plan_id, number, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (const row of plan.periods) period.run(planId, row.number, row.start_time, row.end_time);
  const block = database.prepare('INSERT INTO schedule_plan_blocks (plan_id, date_from, date_to) VALUES (?, ?, ?)');
  for (const row of plan.blocks) block.run(planId, row.from, row.to);
}

function insertItem(database: Database, planId: number, item: Row): number {
  return Number(database.prepare(`INSERT INTO schedule_plan_items (plan_id, ${ITEM_COLUMNS.join(', ')}) VALUES (@plan_id, ${named(ITEM_COLUMNS)})`)
    .run({ plan_id: planId, ...Object.fromEntries(ITEM_COLUMNS.map((key) => [key, item[key]])) }).lastInsertRowid);
}

/** Item ids stay: a stored item is updated, a new one inserted, a missing one deleted. */
function saveItems(database: Database, planId: number, items: Row[]) {
  const kept = new Set(items.map((item) => item.id).filter((value) => value != null));
  for (const row of database.prepare('SELECT id FROM schedule_plan_items WHERE plan_id = ?').all(planId) as Row[]) {
    if (!kept.has(row.id)) database.prepare('DELETE FROM schedule_plan_items WHERE id = ?').run(row.id);
  }
  const update = database.prepare(`UPDATE schedule_plan_items SET ${ITEM_COLUMNS.map((key) => `${key} = @${key}`).join(', ')} WHERE id = @id`);
  for (const item of items) {
    if (item.id == null) insertItem(database, planId, item);
    else update.run({ id: item.id, ...Object.fromEntries(ITEM_COLUMNS.map((key) => [key, item[key]])) });
  }
}

/** A day change on a day its item no longer takes place (weekday, week, date) would never show again. */
function pruneDayChanges(database: Database, planId: number) {
  const plan = planById(database, planId);
  const items = new Map<number, Row>(plan.items.map((item: Row) => [item.id, item]));
  const rows = database.prepare('SELECT c.id, c.item_id, c.date_key FROM schedule_day_changes c JOIN schedule_plan_items i ON i.id = c.item_id WHERE i.plan_id = ?').all(planId) as Row[];
  for (const row of rows) {
    if (!itemOccursOn(plan, items.get(row.item_id)!, row.date_key)) database.prepare('DELETE FROM schedule_day_changes WHERE id = ?').run(row.id);
  }
}

const dayChangeCount = (database: Database, planId: number): number => (database.prepare(
  'SELECT COUNT(*) AS n FROM schedule_day_changes c JOIN schedule_plan_items i ON i.id = c.item_id WHERE i.plan_id = ?',
).get(planId) as Row).n;

function assertPlanRoom(database: Database, userId: number) {
  if ((database.prepare('SELECT COUNT(*) AS n FROM schedule_plans WHERE user_id = ?').get(userId) as Row).n >= MAX_PLANS_PER_PERSON) {
    refuse('schedule_plan_limit', `A person has at most ${MAX_PLANS_PER_PERSON} plans.`);
  }
}

/**
 * "Effective from" a Monday: the old plan ends the day before, a copy with the
 * changes starts then, and day changes from then on move to the copy's items.
 * @returns id of the new plan
 */
function splitPlan(database: Database, old: Row, plan: Row, from: string): number {
  const next: Row = { ...plan, series_id: old.series_id ?? old.id, valid_from: from };
  const planId = insertPlan(database, next);
  replacePeriodsAndBlocks(database, planId, next);
  const newIds = new Map();
  for (const item of next.items) {
    // A one-off date before the change stays with the old plan alone.
    if (item.date && item.date < from) continue;
    const itemId = insertItem(database, planId, item);
    if (item.id != null) newIds.set(item.id, itemId);
  }
  const later = database.prepare(`SELECT c.id, c.item_id FROM schedule_day_changes c JOIN schedule_plan_items i ON i.id = c.item_id
    WHERE i.plan_id = ? AND c.date_key >= ?`).all(old.id, from) as Row[];
  for (const change of later) {
    if (newIds.has(change.item_id)) database.prepare('UPDATE schedule_day_changes SET item_id = ? WHERE id = ?').run(newIds.get(change.item_id), change.id);
    else database.prepare('DELETE FROM schedule_day_changes WHERE id = ?').run(change.id);
  }
  database.prepare('UPDATE schedule_plans SET valid_until = ?, revision = revision + 1 WHERE id = ?').run(shiftDateKey(from, -1), old.id);
  pruneDayChanges(database, planId);
  return planId;
}

router.get('/plans', validateRequest(), answering((req, res, database) => {
  const user = listedUser(req, database);
  const rows = user
    ? database.prepare('SELECT * FROM schedule_plans WHERE user_id = ? ORDER BY name COLLATE NOCASE, valid_from, id').all(user)
    : database.prepare('SELECT * FROM schedule_plans ORDER BY user_id, name COLLATE NOCASE, valid_from, id').all();
  res.json({ data: (rows as Row[]).map((row) => loadPlan(database, row)) });
}));

router.get('/plans/:id', validateRequest(), answering((req, res, database) => {
  const row = planRow(database, pathId(req)) ?? refuse('schedule_plan_not_found', 'Plan not found.', 404);
  res.json({ data: loadPlan(database, row) });
}));

router.post('/plans', refuseForeignOwner('body'), validateRequest(), answering((req, res, database) => {
  const user = newOwner(req, database);
  const planId = withTx(database, () => {
    assertPlanRoom(database, user);
    const plan = planFrom(database, req.body, user);
    const created = insertPlan(database, plan);
    replacePeriodsAndBlocks(database, created, plan);
    for (const item of plan.items) insertItem(database, created, item);
    return created;
  });
  res.status(201).json({ data: planById(database, planId) });
}));

router.put('/plans/:id', validateRequest(), answering((req, res, database) => {
  const old = ownPlan(req, database);
  const body = req.body ?? {};
  assertRevision(database, old, body.revision);
  const from = dayOrNull(body.effective_from, 'effective_from');
  const since = from ?? '';
  if (from && isoWeekday(from) !== 1) refuse('schedule_effective_from_not_monday', 'effective_from must be a Monday.');
  if (from && old.valid_until && from > old.valid_until) refuse('schedule_effective_from_outside', 'effective_from lies after the plan ends.');
  // On or before the first day there is no earlier part to keep.
  const split = since !== '' && !(old.valid_from && since <= old.valid_from);
  const result = withTx(database, () => {
    const plan = planFrom(database, split ? { ...body, valid_from: since } : body, old.user_id, old, split ? since : null);
    const changesBefore = dayChangeCount(database, old.id);
    let planId = old.id;
    if (split) {
      assertPlanRoom(database, old.user_id);
      planId = splitPlan(database, old, plan, since);
    } else {
      updatePlanRow(database, old.id, plan);
      replacePeriodsAndBlocks(database, old.id, plan);
      saveItems(database, old.id, plan.items);
      pruneDayChanges(database, old.id);
    }
    assertNoSeriesOverlap(database, old.series_id);
    const changesAfter = dayChangeCount(database, old.id) + (split ? dayChangeCount(database, planId) : 0);
    return { planId, ended: split ? old.id : null, dropped: changesBefore - changesAfter };
  });
  res.json({ data: planById(database, result.planId), ended_plan: result.ended == null ? null : planById(database, result.ended), dropped_day_changes: result.dropped });
}));

router.delete('/plans/:id', validateRequest(), answering((req, res, database) => {
  const plan = ownPlan(req, database);
  assertRevision(database, plan, req.query.revision);
  database.prepare('DELETE FROM schedule_plans WHERE id = ?').run(plan.id);
  res.status(204).end();
}));

// ---------------------------------------------------------------- day changes

const CHANGE_COLUMNS = ['cancelled', 'subject_id', 'title', 'room', 'teacher', 'start_time', 'end_time', 'note'];

/** The stored change in the shape a PUT takes back, for undo. */
function changeBody(row: Row | undefined) {
  if (!row) return null;
  const body: Row = {};
  for (const key of CHANGE_COLUMNS) body[key] = key === 'cancelled' ? Boolean(row[key]) : row[key];
  return body;
}

function changeFrom(row: Row) {
  const change: Row = { cancelled: Boolean(row.cancelled), subject_id: row.subject_id ?? null };
  for (const key of ['title', 'room', 'teacher', 'start_time', 'end_time', 'note']) change[key] = textOrNull(row[key]);
  return change;
}

router.put('/day-changes', validateRequest(), answering((req, res, database) => {
  const changes: Row[] = req.body.changes ?? [];
  const clear: Row[] = req.body.clear ?? [];
  const all = [...changes, ...clear];
  if (all.length > MAX_DAY_CHANGES) refuse(null, `changes and clear together may name at most ${MAX_DAY_CHANGES} lessons.`);
  // Every item and the right to it first, so a foreign one is a 403 whatever else is wrong.
  const items = new Map<number, { item: Row; plan: Row }>();
  for (const row of all) {
    if (items.has(row.item_id)) continue;
    const item = database.prepare('SELECT * FROM schedule_plan_items WHERE id = ?').get(row.item_id) as Row | undefined
      ?? refuse('schedule_plan_item_not_found', 'Plan item not found.', 404);
    const plan = planById(database, item.plan_id);
    if (!mineOrAdmin(req, plan.user_id)) refuse(null, 'Forbidden.', 403);
    items.set(row.item_id, { item, plan });
  }
  const seen = new Set();
  for (const row of all) {
    row.date_key = requiredDay(row.date_key, 'date_key');
    const key = `${row.item_id}:${row.date_key}`;
    if (seen.has(key)) refuse('schedule_change_duplicate', 'A lesson and date may appear only once.');
    seen.add(key);
  }
  const writes = changes.map((row) => {
    const { item, plan } = items.get(row.item_id)!;
    const change = changeFrom(row);
    if (!change.cancelled && CHANGE_COLUMNS.every((key) => change[key] === null || key === 'cancelled')) {
      refuse('schedule_change_empty', 'A change must change something.');
    }
    if ((change.start_time == null) !== (change.end_time == null)) refuse(null, 'start_time and end_time must be provided together.');
    if (change.subject_id != null && subjectById(database, change.subject_id)?.user_id !== plan.user_id) {
      refuse('schedule_subject_not_found', 'subject_id does not exist.');
    }
    const blocks = plan.blocks.map((block: Row) => ({ date_from: block.from, date_to: block.to }));
    if (!itemOccursOn(plan, item, row.date_key) || !insideValidity(plan, blocks, row.date_key)) {
      refuse('schedule_change_no_occurrence', 'The lesson does not take place on this date.');
    }
    return { itemId: item.id, dateKey: row.date_key, change };
  });

  const result = withTx(database, () => {
    const find = database.prepare('SELECT * FROM schedule_day_changes WHERE item_id = ? AND date_key = ?');
    const upsert = database.prepare(`INSERT INTO schedule_day_changes (item_id, date_key, ${CHANGE_COLUMNS.join(', ')})
      VALUES (@item_id, @date_key, ${named(CHANGE_COLUMNS)})
      ON CONFLICT (item_id, date_key) DO UPDATE SET ${CHANGE_COLUMNS.map((key) => `${key} = excluded.${key}`).join(', ')},
        kept_color = CASE WHEN excluded.subject_id IS subject_id AND excluded.title IS title THEN kept_color END,
        kept_no_room = CASE WHEN excluded.subject_id IS subject_id AND excluded.title IS title AND excluded.room IS room THEN kept_no_room ELSE 0 END`);
    const previous = [];
    for (const { itemId, dateKey, change } of writes) {
      previous.push({ item_id: itemId, date_key: dateKey, change: changeBody(find.get(itemId, dateKey) as Row | undefined) });
      upsert.run({ ...change, cancelled: Number(change.cancelled), item_id: itemId, date_key: dateKey });
    }
    let cleared = 0;
    for (const row of clear) {
      const old = find.get(row.item_id, row.date_key) as Row | undefined;
      if (!old) continue;
      previous.push({ item_id: row.item_id, date_key: row.date_key, change: changeBody(old) });
      database.prepare('DELETE FROM schedule_day_changes WHERE id = ?').run(old.id);
      cleared += 1;
    }
    return { written: writes.length, cleared, previous };
  });
  res.json({ data: result });
}));

// ---------------------------------------------------------------- rotation -> timetable

/**
 * What a rotation used as a timetable becomes: one lesson per cycle-day row with
 * clock times, the times as periods, the chosen custom fields as subject, room
 * and teacher. Reads only.
 */
function conversion(database: Database, pattern: Row, body: Row) {
  const weeks = pattern.cycle_length / 7;
  if (!Number.isInteger(weeks) || weeks > MAX_PLAN_WEEKS) {
    refuse('schedule_convert_cycle_length', `Only a cycle of whole weeks, at most ${MAX_PLAN_WEEKS}, can become a timetable.`);
  }
  const days = database.prepare('SELECT * FROM schedule_pattern_days WHERE pattern_id = ? AND shift_type_id IS NOT NULL ORDER BY position, id').all(pattern.id) as Row[];
  const typeIds = [...new Set(days.map((day) => day.shift_type_id))];
  const types = new Map<number, Row>();
  if (typeIds.length) {
    const list = sqlInList(typeIds);
    for (const row of database.prepare(`SELECT * FROM schedule_shift_types WHERE id IN (${list.sql})`).all(list.param) as Row[]) types.set(row.id, row);
  }
  const lessons = days.filter((day) => types.get(day.shift_type_id)!.start_time && types.get(day.shift_type_id)!.end_time);
  if (!lessons.length) refuse('schedule_convert_nothing', 'The rotation has no entry with clock times.');
  if (lessons.length > MAX_PLAN_ITEMS) refuse('schedule_convert_too_large', `A plan has at most ${MAX_PLAN_ITEMS} lessons.`);

  const attached = fieldsForShiftTypes(database, typeIds);
  const fields = new Map<number, Row>();
  for (const typeId of typeIds) for (const field of attached.get(typeId) ?? []) if (!fields.has(field.id)) fields.set(field.id, field);
  const chosen = (key: string, fallback: number | null) => {
    const value = body[key] === undefined ? fallback : body[key];
    if (value != null && !fields.has(value)) refuse('schedule_selected_custom_field_not_found', 'custom_field_id does not exist.');
    return value;
  };
  const mapping = {
    subject_field_id: chosen('subject_field_id', [...fields.values()].find((field) => field.show_in_overlay)?.id ?? null),
    room_field_id: chosen('room_field_id', null),
    teacher_field_id: chosen('teacher_field_id', null),
  };

  const timeKey = (type: Row) => `${type.start_time}-${type.end_time}`;
  const slots = [...new Set(lessons.map((day) => timeKey(types.get(day.shift_type_id)!)))].sort();
  const periods = slots.length > MAX_PLAN_PERIODS ? [] : slots.map((slot, index) => {
    const [start, end] = slot.split('-');
    return { number: index + 1, start_time: start, end_time: end };
  });

  const values = fieldValuesFor(database, 'pattern_day', lessons.map((day) => day.id));
  const monday = mondayOf(pattern.anchor_date);
  const subjects = subjectsOf(database, pattern.user_id);
  const fresh: Row[] = [];
  const items = lessons.map((day) => {
    const type = types.get(day.shift_type_id)!;
    const value = (fieldId: number | null) => (fieldId == null ? null : textOrNull(values.get(day.id)?.[fieldId])?.slice(0, MAX_PLAN_TEXT) ?? null);
    const dateKey = shiftDateKey(pattern.anchor_date, day.position);
    const name = value(mapping.subject_field_id);
    if (name && !subjects.some((row) => sameName(row.name, name)) && !fresh.some((row) => sameName(row.name, name))) {
      fresh.push({ name, color: type.color });
    }
    const period = periods.find((row) => row.start_time === type.start_time && row.end_time === type.end_time)?.number ?? null;
    return {
      week_index: weeks === 1 ? null : Math.floor(daysBetweenDateKeys(monday, dateKey)! / 7) % weeks,
      weekday: isoWeekday(dateKey),
      date: null,
      period,
      start_time: period == null ? type.start_time : null,
      end_time: period == null ? type.end_time : null,
      subject_name: name,
      subject_id: null,
      title: name ? null : type.name,
      label: null,
      room: value(mapping.room_field_id),
      teacher: value(mapping.teacher_field_id),
      color: name ? null : type.color,
    };
  }).sort((a, b) => (a.week_index ?? 0) - (b.week_index ?? 0) || a.weekday - b.weekday || (a.period ?? 0) - (b.period ?? 0));

  const category = body.category ?? 'school';
  const plan = {
    user_id: pattern.user_id, series_id: null, source_pattern_id: pattern.id,
    name: textOrNull(body.name) ?? pattern.name,
    category, kind: 'timetable', weeks, anchor_date: monday,
    valid_from: pattern.valid_from, valid_until: pattern.valid_until,
    active: true, only_without_others: false, pause_school_holidays: body.pause_school_holidays === true, pause_public_holidays: false,
    counts_as_work: WORK_CATEGORIES.has(category),
    periods, blocks: [], items,
  };
  // Older rotations this one hid apply again once it is off.
  const others = database.prepare('SELECT * FROM schedule_patterns WHERE user_id = ? AND is_active = 1 ORDER BY valid_from DESC, id DESC').all(pattern.user_id) as Row[];
  // Newer ones won over it on their days; there the lessons now show beside them.
  const rank = others.findIndex((row) => row.id === pattern.id);
  const overlaps = (row: Row) => (!row.valid_from || !pattern.valid_until || row.valid_from <= pattern.valid_until)
    && (!row.valid_until || !pattern.valid_from || row.valid_until >= pattern.valid_from);
  const revealed = others.slice(rank + 1).filter(overlaps);
  const overlapping = others.slice(0, rank).filter(overlaps);
  return {
    plan,
    fresh,
    answer: {
      fields: [...fields.values()].map((field) => ({ id: field.id, name: field.name })),
      mapping,
      subjects: [...new Set(items.map((item) => item.subject_name).filter(Boolean))],
      skipped: days.length - lessons.length,
      revealed_pattern_ids: revealed.map((row) => row.id),
      overlapping_pattern_ids: overlapping.map((row) => row.id),
    },
  };
}

router.post('/patterns/:id/convert', validateRequest(), answering((req, res, database) => {
  const pattern = database.prepare('SELECT * FROM schedule_patterns WHERE id = ?').get(pathId(req)) as Row | undefined
    ?? refuse('schedule_pattern_not_found', 'Pattern not found.', 404);
  if (!mineOrAdmin(req, pattern.user_id)) refuse(null, 'Forbidden.', 403);
  if (!pattern.is_active) refuse('schedule_convert_inactive', 'The rotation is switched off.');
  const converted = database.prepare('SELECT * FROM schedule_plans WHERE source_pattern_id = ? ORDER BY id').get(pattern.id) as Row | undefined;
  if (converted) refuse('schedule_convert_done', 'This rotation already has a plan.', 409, { plan: loadPlan(database, converted) });
  const body = req.body ?? {};
  const { plan, fresh, answer } = conversion(database, pattern, body);
  if (body.dry_run) return res.json({ data: { plan, ...answer } });

  const created_subject_ids: number[] = [];
  const planId = withTx(database, () => {
    assertPlanRoom(database, pattern.user_id);
    const insert = database.prepare('INSERT INTO schedule_subjects (user_id, name, color) VALUES (?, ?, ?)');
    for (const subject of fresh) created_subject_ids.push(Number(insert.run(pattern.user_id, subject.name, subject.color).lastInsertRowid));
    const subjects = subjectsOf(database, pattern.user_id);
    const created = insertPlan(database, plan);
    replacePeriodsAndBlocks(database, created, plan);
    for (const item of plan.items) {
      const subjectId = item.subject_name ? subjects.find((row) => sameName(row.name, item.subject_name!))!.id : null;
      insertItem(database, created, { ...item, subject_id: subjectId });
    }
    database.prepare('UPDATE schedule_patterns SET is_active = 0 WHERE id = ?').run(pattern.id);
    return created;
  });
  resyncQuietly(database, pattern.user_id);
  return res.status(201).json({ data: { plan: planById(database, planId), ...answer, created_subject_ids } });
}));

export default router;
