/**
 * Was a dose missed (#2879)? The one rule for the intake log.
 *
 * The data can only support "missed" for a ROW: the reminder run writes a
 * `pending` entry for every planned dose that falls due while the medication and
 * its schedule are switched on (services/medication-scheduler.js). No row means
 * no claim - nothing is made up for days without one (server off, Health off,
 * paused medication), and an as-needed dose has no `scheduled_at`.
 *
 * A `pending` row is missed once its day is over on the household's calendar,
 * unless the dose lies outside what was ever planned: before the medication or
 * the schedule existed (the run writes today's earlier slots as soon as one is
 * added), or outside the schedule's own days. `end_date` on the medication is the
 * last day of intake (#1942).
 *
 * Erasable TS syntax only.
 */
import { medicationEndedOn } from '../../public/shared/medication-end.ts';
import { utcToWall } from '../utils/timezone.js';

export interface MissedDoseInput {
  status: string;
  scheduled_at: string | null;
}

export interface MissedDoseContext {
  todayKey: string;
  timeZone: string;
  medication: { created_at?: string | null; end_date?: string | null };
  /** null: the schedule of this entry was deleted. */
  schedule?: { created_at?: string | null; start_date?: string | null; end_date?: string | null } | null;
}

export function isMissedDose(log: MissedDoseInput, { todayKey, timeZone, medication, schedule }: MissedDoseContext): boolean {
  if (log.status !== 'pending' || !log.scheduled_at) return false;
  const planned = log.scheduled_at.slice(0, 16);
  const day = planned.slice(0, 10);
  if (day >= todayKey) return false;
  if (medicationEndedOn(medication, day)) return false;
  if (schedule?.start_date && day < schedule.start_date) return false;
  if (schedule?.end_date && day > schedule.end_date) return false;
  // `created_at` is UTC, `scheduled_at` the household's wall clock.
  return [medication.created_at, schedule?.created_at].every((created) => {
    const wall = created ? utcToWall(created, timeZone) : null;
    return !wall || planned >= `${wall.date}T${wall.time.slice(0, 5)}`;
  });
}
