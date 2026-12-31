/**
 * Module: family statuses - the availability block of GET /dashboard as one
 *         overview slice (phase 2, section D, contract E10)
 * Purpose: the per-member availability status for the family card (#1591):
 *          state, note, expiry and when it was last updated, for every
 *          household member with an active (non-expired) status.
 *
 * THE CONTRACT. familyStatusesOverviewSlice(db, actor, ctx, options, guard) is
 * synchronous and sees no request. It compares self-set expiry against
 * `ctx.now` (formatted as ISO-8601 UTC without milliseconds). When
 * `options.includeScheduleAbsences` is true and `ctx.today` is set, household
 * members without an active self-set status who have a full-day absence
 * (vacation or sick shift type) in Schedule today are appended as derived
 * `away` entries (`source: 'schedule'`, `note: null`, expiring at end of
 * `ctx.today` in `ctx.zone`).
 *
 * The list is household-wide for self-set statuses: every active status is
 * listed for every viewer, same as the member list (members-slices.ts) - the
 * status belongs to the person, not to a module a viewer could be denied.
 * Callers gate `includeScheduleAbsences` on the `schedule` module's access
 * and household switch.
 *
 * ONE FAILURE: the block had its own try/catch in the route that answered `[]`
 * and logged nothing. `guard` (the route's runSlice()) carries it under the
 * name `familyStatuses` with the same failure value `[]`, and now logs
 * `familyStatuses error:` like every other block. Schedule derivation runs
 * under its own `familyStatusesSchedule` guard so a broken schedule read
 * never drops self-set statuses. Without a guard a failure throws.
 *
 * THE EMPTY KEY STAYS IN THE ROUTE (emptyAnswer): this block carries no module
 * gate, so there is no DENIED_PAYLOAD entry for it to come from.
 *
 * Dependencies: server/authorize/index.ts (types only), services/household-members.js,
 *               services/schedule.js, utils/timezone.js.
 * Erasable TS syntax only.
 */

import type { Database, RowReader } from '../authorize/index.ts';
import type { OverviewContext, SliceGuard } from './tasks-slices.ts';
import { householdMemberSql } from './household-members.js';
import { scheduleData } from './schedule.js';
import { localToUTCPrecise } from '../utils/timezone.js';

const ABSENCE_SHIFT_ICONS = new Set(['tree-palm', 'thermometer']);

type FamilyStatus = {
  user_id: number;
  state: string;
  note: string | null;
  expires_at: string;
  updated_at: string;
  source?: 'schedule';
};

type ScheduleEntryLike = {
  user_id: number;
  is_free?: boolean;
  shift_type?: { start_time?: unknown; end_time?: unknown; icon?: unknown } | null;
};

/** Options controlling whether derived Schedule absences join the slice. */
export type FamilyStatusesOverviewOptions = Readonly<{
  /** When true, derive `away` from full-day vacation/sick shifts on `ctx.today`. */
  includeScheduleAbsences?: boolean;
}>;

export type FamilyStatusesOverview = { familyStatuses: FamilyStatus[] };

const passThrough: SliceGuard = (_name, read) => read();

function toUtcIsoSeconds(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function isFullDayAbsence(shiftType: ScheduleEntryLike['shift_type']): boolean {
  if (!shiftType) return false;
  if (shiftType.start_time != null || shiftType.end_time != null) return false;
  return typeof shiftType.icon === 'string' && ABSENCE_SHIFT_ICONS.has(shiftType.icon);
}

/**
 * The active availability statuses of the household, most recently updated
 * first, followed by derived `away` entries from Schedule full-day absences
 * when `options.includeScheduleAbsences` is enabled.
 *
 * @param db       the connection of the request
 * @param _actor   the row reader of the request (self-set statuses are household-wide)
 * @param ctx      today, zone and now of the request
 * @param options  whether to include Schedule-derived full-day absences
 * @param guard    the route's runSlice(); without it a failing read throws
 */
export function familyStatusesOverviewSlice(
  db: Database,
  _actor: RowReader,
  ctx: OverviewContext,
  options: FamilyStatusesOverviewOptions = {},
  guard: SliceGuard = passThrough,
): FamilyStatusesOverview {
  const now = ctx?.now ?? new Date();
  const nowIso = toUtcIsoSeconds(now);
  const selfSet = guard('familyStatuses', (): FamilyStatus[] => db.prepare(`
    SELECT a.user_id,
           a.state,
           a.note,
           a.expires_at,
           a.updated_at
    FROM user_availability a
    JOIN users u ON u.id = a.user_id
    WHERE ${householdMemberSql('u')}
      AND a.expires_at > ?
    ORDER BY a.updated_at DESC
  `).all(nowIso) as FamilyStatus[], []);

  if (!options.includeScheduleAbsences || !ctx?.today) {
    return { familyStatuses: selfSet };
  }

  const seen = new Set(selfSet.map((row) => row.user_id));
  const derived = guard('familyStatusesSchedule', (): FamilyStatus[] => {
    const memberIds = new Set(
      (db.prepare(`SELECT id FROM users WHERE ${householdMemberSql('users')}`).all() as { id: number }[])
        .map((row) => row.id),
    );
    const endOfDayIso = localToUTCPrecise(`${ctx.today}T23:59:59`, ctx.zone || 'UTC');
    // Not `now`: the answer must not change from request to request over an unchanged day.
    const startOfDayIso = localToUTCPrecise(`${ctx.today}T00:00:00`, ctx.zone || 'UTC');
    const entries = scheduleData(db, ctx.today, ctx.today, null).entries as ScheduleEntryLike[];
    const rows: FamilyStatus[] = [];
    for (const entry of entries) {
      if (entry.is_free || !isFullDayAbsence(entry.shift_type)) continue;
      if (!memberIds.has(entry.user_id) || seen.has(entry.user_id)) continue;
      seen.add(entry.user_id);
      rows.push({
        user_id: entry.user_id,
        state: 'away',
        note: null,
        expires_at: endOfDayIso,
        updated_at: startOfDayIso,
        source: 'schedule',
      });
    }
    return rows;
  }, []);

  return { familyStatuses: derived.length ? [...selfSet, ...derived] : selfSet };
}
