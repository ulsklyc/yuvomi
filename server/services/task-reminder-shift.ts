/**
 * Module: Tasks (reminders of a moved task)
 * Purpose: when an edit moves the due date or time of a task, the reminders of
 *          every member go along by the same distance (#4184).
 *
 * The distance is measured between the two moments the task is due, read the
 * way the dialog reads them (`dueInstantMs()` in public/utils/reminder-offset.ts):
 * household wall time, and 23:59:59 without a time. So the lead time stays, and
 * the row the dialog writes after the save lands where this one put it.
 *
 * Delivery follows `followInboundStartChange()` for events: a reminder moved
 * into the future may ring again, one that ends in the past keeps its state.
 *
 * Dependencies: utils/timezone.js, services/reminder-delivery-log.js. Synchronous.
 */

import type { Database } from '../authorize/index.ts';
import { hasExplicitZone, householdTimeZone, storedToInstantMsPrecise } from '../utils/timezone.js';
import { forgetReminderDeliveries } from './reminder-delivery-log.js';

type Due = { due_date?: string | null; due_time?: string | null };

const dueWall = ({ due_date, due_time }: Due) => `${due_date}T${due_time || '23:59:59'}`;

/** `remind_at` is UTC, with or without a zone suffix. */
const remindAtMs = (value: string) => Date.parse(hasExplicitZone(value) ? value : `${value}Z`);

/**
 * Call inside the transaction that wrote the new due date. Nothing moves when
 * the due date comes or goes: there is no distance to measure.
 */
export function followTaskDueChange(
  d: Database,
  before: Due & { id: number },
  dueDate: string | null | undefined,
  dueTime: string | null | undefined,
  nowMs: number = Date.now(),
): void {
  if (!before.due_date || !dueDate) return;
  const from = dueWall(before);
  const to = dueWall({ due_date: dueDate, due_time: dueTime });
  if (from === to) return;
  const rows = d.prepare("SELECT id, remind_at FROM reminders WHERE entity_type = 'task' AND entity_id = ?")
    .all(before.id) as { id: number; remind_at: string }[];
  if (rows.length === 0) return;
  const zone = householdTimeZone(d);
  const oldDue = storedToInstantMsPrecise(from, zone);
  const newDue = storedToInstantMsPrecise(to, zone);
  if (oldDue === null || newDue === null || oldDue === newDue) return;

  const move = d.prepare('UPDATE reminders SET remind_at = ? WHERE id = ?');
  const rearm = d.prepare('UPDATE reminders SET remind_at = ?, pushed_at = NULL, dismissed = 0 WHERE id = ?');
  for (const row of rows) {
    const next = new Date(remindAtMs(String(row.remind_at)) + newDue - oldDue);
    if (Number.isNaN(next.getTime())) continue;
    const at = next.toISOString().slice(0, 19);
    if (next.getTime() > nowMs) {
      rearm.run(at, row.id);
      forgetReminderDeliveries(d, row.id);
    } else {
      move.run(at, row.id);
    }
  }
}
