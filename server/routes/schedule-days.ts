/**
 * Module: one schedule day in one write
 * Purpose: PUT /days/:dateKey - the override of a day and its extra shifts in
 *          one transaction, answering the body that undoes it. "Leave early and
 *          take the rest as holiday" is one request instead of four.
 * Dependencies: services/schedule.js (the day it answers),
 *          services/schedule-entry-times.ts, routes/schedule.js (owner and
 *          field rules), routes/schedule-plans.ts (refusals).
 */
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';
import { validateRequest } from '../api/validate-request.ts';
import { withTx } from '../db/tx.ts';
import { date, id } from '../api/formats.ts';
import { createLogger } from '../logger.js';
import { nonMemberMessage } from '../services/household-members.js';
import { scheduleData, fieldValuesFor, dropAllValues } from '../services/schedule.js';
import { syncScheduleRemindersForUser } from '../services/schedule-reminders.js';
import { applyEntryTimes, entryTimesOf, timesError, timesInput, TIMES_NEED_SHIFT_MESSAGE, type TimesColumn } from '../services/schedule-entry-times.ts';
import { rejectedScheduleOwner, refuseForeignOwner, replaceFieldValues, validateFieldValues, validateDetachedValues, restoreDetachedValues, SHIFT_TYPE_GONE_MESSAGE } from './schedule.js';
import { answering, refuse } from './schedule-plans.ts';
import type { Database } from '../authorize/index.ts';

type Row = Record<string, any>;

const router = express.Router();
const log = createLogger('Schedule');

const overrideOn = (database: Database, userId: number, dateKey: string) =>
  database.prepare('SELECT * FROM schedule_overrides WHERE user_id = ? AND date_key = ?').get(userId, dateKey) as Row | undefined;

/** A stored row as the body that would write it again. */
function bodyOf(database: Database, column: TimesColumn, entryType: 'override' | 'extra_shift', row: Row): Row {
  const times = entryTimesOf(database, column, [row.id]).get(row.id);
  const detached = fieldValuesFor(database, entryType, [row.id], { detached: true }).get(row.id);
  return {
    ...(detached ? { detached_field_values: detached } : {}),
    shift_type_id: row.shift_type_id,
    start_time: times?.start_time ?? null,
    end_time: times?.end_time ?? null,
    note: row.note ?? null,
    field_values: fieldValuesFor(database, entryType, [row.id]).get(row.id) ?? {},
    ...(entryType === 'override' ? { keep_lessons: Boolean(times?.keep_lessons) } : { reminder_offset_minutes: row.reminder_offset_minutes ?? null }),
  };
}

function assertShiftType(database: Database, typeId: number | null) {
  if (typeId != null && !database.prepare('SELECT 1 FROM schedule_shift_types WHERE id = ?').get(typeId)) refuse('schedule_selected_shift_type_not_found', SHIFT_TYPE_GONE_MESSAGE);
}

function checkedTimes(body: Row, typeId: number | null) {
  const input = timesInput(body);
  const wrong = timesError(input, typeId);
  if (wrong) refuse(wrong === TIMES_NEED_SHIFT_MESSAGE ? 'schedule_times_need_shift' : null, wrong);
  return input;
}

function checkedFields(raw: unknown, typeId: number | null): [number, string][] {
  const fields = validateFieldValues(raw, typeId);
  if (fields.error) refuse(null, fields.error);
  return fields.values as [number, string][];
}

function checkedDetached(raw: unknown): [number, string][] {
  const detached = validateDetachedValues(raw as Record<string, unknown> | undefined);
  if (detached.error) refuse(null, detached.error);
  return detached.values as [number, string][];
}

const noteOf = (value: unknown): string | null => (value == null ? null : String(value).trim() || null);

function removeRow(database: Database, table: 'schedule_overrides' | 'schedule_extra_shifts', entryType: 'override' | 'extra_shift', rowId: number) {
  database.prepare('DELETE FROM schedule_custom_field_values WHERE entry_type = ? AND entry_id = ?').run(entryType, rowId);
  database.prepare(`DELETE FROM ${table} WHERE id = ?`).run(rowId);
}

/** `main`: the whole override, null to remove it. @returns what it was */
function writeMain(database: Database, userId: number, dateKey: string, main: Row | null): Row | null {
  const old = overrideOn(database, userId, dateKey);
  const previous = old ? bodyOf(database, 'override_id', 'override', old) : null;
  if (main === null) {
    if (old) removeRow(database, 'schedule_overrides', 'override', old.id);
    return previous;
  }
  const typeId: number | null = main.shift_type_id;
  assertShiftType(database, typeId);
  const times = checkedTimes({ ...main, start_time: main.start_time ?? null, end_time: main.end_time ?? null }, typeId);
  const sameType = old?.shift_type_id === typeId;
  const values = main.field_values === undefined && old && sameType ? null : checkedFields(main.field_values, typeId);
  const detached = checkedDetached(main.detached_field_values);
  if (old && !sameType) dropAllValues(database, 'override', old.id);
  const row = database.prepare(`INSERT INTO schedule_overrides (user_id, date_key, shift_type_id, note) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, date_key) DO UPDATE SET shift_type_id = excluded.shift_type_id, note = excluded.note RETURNING id`)
    .get(userId, dateKey, typeId, noteOf(main.note)) as Row;
  if (values) replaceFieldValues('override', row.id, values);
  restoreDetachedValues('override', row.id, detached);
  applyEntryTimes(database, 'override_id', row.id, { ...times, keep_lessons: main.keep_lessons ?? times.start_time != null });
  return previous;
}

/** Adds, changes and removes the day's extra shifts. @returns the operations that undo it */
function writeExtras(database: Database, userId: number, actorId: number, dateKey: string, extras: Row) {
  const add: Row[] = extras.add ?? [];
  const update: Row[] = extras.update ?? [];
  const remove: number[] = extras.remove ?? [];
  const named = [...update.map((row) => row.id), ...remove];
  if (new Set(named).size !== named.length) refuse('schedule_day_duplicate', 'An extra shift may be named only once.');
  const own = (extraId: number) => database.prepare('SELECT * FROM schedule_extra_shifts WHERE id = ? AND user_id = ? AND date_key = ?').get(extraId, userId, dateKey) as Row | undefined
    ?? refuse('schedule_extra_shift_not_found', 'Extra shift not found.', 404);
  const undo = { add: [] as Row[], update: [] as Row[], remove: [] as number[] };

  for (const extraId of remove) {
    const old = own(extraId);
    undo.add.push(bodyOf(database, 'extra_id', 'extra_shift', old));
    removeRow(database, 'schedule_extra_shifts', 'extra_shift', old.id);
  }
  for (const change of update) {
    const old = own(change.id);
    undo.update.push({ id: old.id, ...bodyOf(database, 'extra_id', 'extra_shift', old) });
    const typeId: number = change.shift_type_id ?? old.shift_type_id;
    assertShiftType(database, typeId);
    const times = checkedTimes(change, typeId);
    const values = change.field_values === undefined && typeId === old.shift_type_id ? null : checkedFields(change.field_values, typeId);
    if (typeId !== old.shift_type_id) dropAllValues(database, 'extra_shift', old.id);
    database.prepare('UPDATE schedule_extra_shifts SET shift_type_id = ?, note = ?, reminder_offset_minutes = ? WHERE id = ?').run(
      typeId,
      change.note === undefined ? old.note : noteOf(change.note),
      change.reminder_offset_minutes === undefined ? old.reminder_offset_minutes : change.reminder_offset_minutes,
      old.id,
    );
    if (values) replaceFieldValues('extra_shift', old.id, values);
    restoreDetachedValues('extra_shift', old.id, checkedDetached(change.detached_field_values));
    applyEntryTimes(database, 'extra_id', old.id, times);
  }
  for (const added of add) {
    assertShiftType(database, added.shift_type_id);
    const times = checkedTimes(added, added.shift_type_id);
    const values = checkedFields(added.field_values, added.shift_type_id);
    const { id: extraId } = database.prepare('INSERT INTO schedule_extra_shifts (user_id, date_key, shift_type_id, note, reminder_offset_minutes, created_by) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
      .get(userId, dateKey, added.shift_type_id, noteOf(added.note), added.reminder_offset_minutes ?? null, actorId) as Row;
    replaceFieldValues('extra_shift', extraId, values);
    restoreDetachedValues('extra_shift', extraId, checkedDetached(added.detached_field_values));
    applyEntryTimes(database, 'extra_id', extraId, times);
    undo.remove.push(extraId);
  }
  return undo;
}

router.put('/days/:dateKey', refuseForeignOwner('body'), validateRequest(), answering((req, res, database) => {
  const actorId: number = req.authUserId || req.session?.userId;
  const key = date(req.params.dateKey, 'date_key', true);
  if (key.error) refuse(null, key.error);
  const user = id(req.body?.user_id ?? actorId, 'user_id');
  if (user.error) refuse(null, user.error);
  const userId = user.value!;
  const dateKey = key.value!;
  if (!database.prepare('SELECT 1 FROM users WHERE id = ?').get(userId)) refuse(null, 'user_id does not exist.');
  const { main, extras } = req.body ?? {};
  if ((main || extras?.add?.length) && rejectedScheduleOwner(database, userId)) refuse(null, nonMemberMessage([userId]));

  const previous = withTx(database, () => ({
    user_id: userId,
    ...(main === undefined ? {} : { main: writeMain(database, userId, dateKey, main) }),
    ...(extras === undefined ? {} : { extras: writeExtras(database, userId, actorId, dateKey, extras) }),
  }));
  try { syncScheduleRemindersForUser(database, userId); }
  catch (err) { log.error('Error resyncing schedule reminders after a day write:', err instanceof Error ? err.message : err); }
  res.json({ data: { entries: scheduleData(database, dateKey, dateKey, userId).entries, previous } });
}));

export default router;
