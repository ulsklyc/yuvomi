/**
 * Module: Per-synced-calendar reminder rules (#1408)
 * Purpose: Reconcile `event_rule` reminders for future occurrences (single and
 *          recurring) of synced calendars (Google, CalDAV, Apple/iCloud, ICS
 *          subscriptions) that carry a `reminder_offsets` rule.
 *
 * Only assigned members who pass event visibility, calendar module permission,
 * and have not muted the calendar receive rule reminders. Unassigned events
 * produce none.
 *
 * Each (event_id, occurrence_key, user_id, offset_minutes) has one stable row
 * in `calendar_rule_reminder_entries`. A moved event, or an occurrence changed
 * in Yuvomi (a child row of its series), keeps that anchor and re-arms only when
 * the reminder instant changed and is still in the future. An occurrence a
 * provider changed arrives as an event of its own, beside an exception on the
 * series, and gets its own anchor.
 */

import { actorForUser, authorize, reminderTargetVisible } from '../authorize/index.ts';
import { withTx } from '../db/tx.ts';
import { createLogger } from '../logger.js';
import { remindAtCompareKey, remindAtUtcSql } from '../utils/reminder-schedule.js';
import { readSetting } from '../settings/registry.ts';
import { MAX_DEFAULT_REMINDERS, VALID_REMINDER_OFFSETS } from '../settings/values.ts';
import {
  householdTimeZone,
  localToUTCPrecise,
  shiftDateKey,
  storedToInstantMsPrecise,
  todayKey,
} from '../utils/timezone.js';
import {
  expandRecurringEvents,
  loadEventExceptions,
  occurrenceSlotOf,
  seriesReadingZone,
} from './calendar-events.js';
import { forgetReminderDeliveries } from './reminder-delivery-log.js';
import { householdDisabledModules } from './household-modules.js';
import { householdMemberSql } from './household-members.js';

const log = createLogger('EventRuleReminders');

// Covers the maximum offset (14 days = 20160 min) plus a 7-day margin.
export const REMINDER_WINDOW_DAYS = 21;

const SINGLE_OCCURRENCE_KEY = 'single';

/** @param {number} n */
function pad(n) {
  return String(n).padStart(2, '0');
}

/** @param {number} ms */
function msToNaiveUtc(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/**
 * Stable calendar key used by the per-user opt-out preference
 * `calendar_rule_reminders_disabled`.
 * @param {'external' | 'subscription'} kind
 * @param {number} id
 */
export function ruleCalendarKey(kind, id) {
  return `${kind === 'subscription' ? 'sub' : 'ext'}:${Number(id)}`;
}

/**
 * Parse a stored JSON `reminder_offsets` column into a sorted unique list of
 * valid lead times in minutes.
 * @param {string | null | undefined} raw
 * @returns {number[]}
 */
export function parseRuleOffsets(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.map(Number).filter((n) => VALID_REMINDER_OFFSETS.includes(n)))]
      .sort((a, b) => a - b);
  } catch {
    return [];
  }
}

/**
 * Validate a `reminder_offsets` input from an API body (`number[] | null`).
 * Returns `{ value: number[], json: string | null }` or `{ error: string }`.
 * @param {unknown} input
 */
export function validateRuleOffsets(input) {
  if (input === null) return { value: [], json: null };
  if (!Array.isArray(input)) {
    return { error: 'reminder_offsets must be an array of minutes or null.' };
  }
  const nums = input.map(Number);
  if (nums.some((n) => !Number.isInteger(n) || !VALID_REMINDER_OFFSETS.includes(n))) {
    return { error: `reminder_offsets: allowed offsets (minutes): ${VALID_REMINDER_OFFSETS.join(', ')}.` };
  }
  const unique = [...new Set(nums)].sort((a, b) => a - b);
  if (unique.length > MAX_DEFAULT_REMINDERS) {
    return { error: `reminder_offsets may hold at most ${MAX_DEFAULT_REMINDERS} offsets.` };
  }
  return {
    value: unique,
    json: unique.length ? JSON.stringify(unique) : null,
  };
}

/**
 * Compute reminder instant (ms and naive-UTC YYYY-MM-DDTHH:MM) for an event
 * occurrence. All-day events anchor at 09:00 household local time.
 * @param {string | null | undefined} startDatetime
 * @param {boolean} allDay
 * @param {number} offsetMinutes
 * @param {string} tz
 */
function occurrenceReminderInstant(startDatetime, allDay, offsetMinutes, tz) {
  const raw = String(startDatetime || '');
  let startMs = null;
  if (allDay || !raw.includes('T')) {
    const day = raw.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
    const utcIso = localToUTCPrecise(`${day}T09:00:00`, tz);
    startMs = Date.parse(utcIso);
  } else {
    startMs = storedToInstantMsPrecise(raw, tz);
  }
  if (startMs === null || Number.isNaN(startMs)) return null;
  const remindMs = startMs - Math.max(0, Number(offsetMinutes) || 0) * 60_000;
  return { ms: remindMs, naiveUtc: msToNaiveUtc(remindMs) };
}

/**
 * @typedef {{ id: number, source?: string, offsets: number[], key: string }} RuleEntry
 */
/** @param {any} database */
function loadActiveRuleCalendars(database) {
  /** @type {Map<number, RuleEntry>} */
  const external = new Map();
  for (const row of database.prepare(
    `SELECT id, source, reminder_offsets FROM external_calendars WHERE reminder_offsets IS NOT NULL`
  ).all()) {
    const offsets = parseRuleOffsets(row.reminder_offsets);
    if (offsets.length) {
      external.set(Number(row.id), { id: Number(row.id), source: row.source, offsets, key: ruleCalendarKey('external', row.id) });
    }
  }
  /** @type {Map<number, RuleEntry>} */
  const subscriptions = new Map();
  for (const row of database.prepare(
    `SELECT id, reminder_offsets FROM ics_subscriptions WHERE reminder_offsets IS NOT NULL`
  ).all()) {
    const offsets = parseRuleOffsets(row.reminder_offsets);
    if (offsets.length) {
      subscriptions.set(Number(row.id), { id: Number(row.id), offsets, key: ruleCalendarKey('subscription', row.id) });
    }
  }
  return { external, subscriptions };
}

/**
 * @param {any} ev
 * @param {Map<number, any>} masterById
 * @param {{ external: Map<number, any>, subscriptions: Map<number, any> }} rules
 */
function ruleForEvent(ev, masterById, rules) {
  const calRefId = ev.calendar_ref_id ?? (ev.recurrence_parent_id ? masterById.get(ev.recurrence_parent_id)?.calendar_ref_id : null);
  const subId = ev.subscription_id ?? (ev.recurrence_parent_id ? masterById.get(ev.recurrence_parent_id)?.subscription_id : null);
  if (calRefId != null) {
    const ext = rules.external.get(Number(calRefId));
    const source = ev.external_source ?? (ev.recurrence_parent_id ? masterById.get(ev.recurrence_parent_id)?.external_source : null);
    if (ext && source === ext.source) return ext;
  }
  if (subId != null) {
    const sub = rules.subscriptions.get(Number(subId));
    if (sub) return sub;
  }
  return null;
}

/** @param {any} database */
function deletePendingRuleReminders(database) {
  database.prepare(`
    DELETE FROM reminders
    WHERE entity_type = 'event_rule' AND dismissed = 0 AND pushed_at IS NULL
  `).run();
}

/**
 * @param {any} database
 * @param {number[]} eventIds
 */
function loadAssigneesByEvent(database, eventIds) {
  /** @type {Map<number, number[]>} */
  const map = new Map();
  if (!eventIds.length) return map;
  const activeUsers = new Set(
    database.prepare(`SELECT id FROM users u WHERE ${householdMemberSql('u')}`).all().map((/** @type {any} */ u) => Number(u.id))
  );
  const stmt = database.prepare(`SELECT user_id FROM event_assignments WHERE event_id = ?`);
  const fallbackStmt = database.prepare(`SELECT assigned_to FROM calendar_events WHERE id = ?`);
  for (const eventId of eventIds) {
    /** @type {Set<number>} */
    const ids = new Set();
    for (const row of stmt.all(eventId)) {
      const uid = Number(row.user_id);
      if (activeUsers.has(uid)) ids.add(uid);
    }
    const primary = fallbackStmt.get(eventId)?.assigned_to;
    if (primary != null && activeUsers.has(Number(primary))) {
      ids.add(Number(primary));
    }
    if (ids.size) map.set(eventId, [...ids]);
  }
  return map;
}

/**
 * @param {number} eventId
 * @param {string} occurrenceKey
 * @param {number} userId
 * @param {number} offsetMinutes
 */
function slotIdentity(eventId, occurrenceKey, userId, offsetMinutes) {
  return `${eventId}|${occurrenceKey}|${userId}|${offsetMinutes}`;
}

/**
 * One entry per occurrence that a rule covers, with the people assigned to it.
 *
 * @param {any} database
 * @param {any} input
 */
function collectCandidates(database, {
  events, rules, masterById, assigneesByEvent, exceptionsByMaster, expandFrom, expandTo,
}) {
  /** @type {any[]} */
  const candidates = [];
  for (const ev of events) {
    const rule = ruleForEvent(ev, masterById, rules);
    if (!rule) continue;
    const assignees = assigneesByEvent.get(ev.id);
    if (!assignees?.length) continue;

    if (ev.recurrence_rule && !ev.recurrence_parent_id) {
      /** @type {any[]} */
      let instances = [];
      try {
        instances = expandRecurringEvents([ev], expandFrom, expandTo, /** @type {any} */ (exceptionsByMaster), {
          householdZone: seriesReadingZone(database, ev) ?? undefined,
        });
      } catch (err) {
        log.warn(`Skipping recurring event ${ev.id} during rule reminder sync:`, err instanceof Error ? err.message : err);
        continue;
      }
      for (const inst of instances) {
        const slot = occurrenceSlotOf(inst);
        const occKey = slot?.key || String(inst.start_datetime).slice(0, 10);
        candidates.push({
          eventId: ev.id,
          sourceEventId: ev.id,
          occurrenceKey: occKey,
          startDatetime: inst.start_datetime,
          allDay: Boolean(ev.all_day),
          assignees,
          rule,
        });
      }
    } else if (ev.recurrence_parent_id != null) {
      candidates.push({
        eventId: Number(ev.recurrence_parent_id),
        sourceEventId: ev.id,
        occurrenceKey: ev.recurrence_id || SINGLE_OCCURRENCE_KEY,
        startDatetime: ev.start_datetime,
        allDay: Boolean(ev.all_day),
        assignees,
        rule,
      });
    } else {
      candidates.push({
        eventId: ev.id,
        sourceEventId: ev.id,
        occurrenceKey: SINGLE_OCCURRENCE_KEY,
        startDatetime: ev.start_datetime,
        allDay: Boolean(ev.all_day),
        assignees,
        rule,
      });
    }
  }

  return candidates;
}

/**
 * Reconcile all `event_rule` reminders across all synced calendars.
 * Safe to call on every notification pass and after every sync run.
 * @param {any} database
 * @param {Date} [now]
 */
export function syncAllEventRuleReminders(database, now = new Date()) {
  withTx(database, () => syncAllEventRuleRemindersTx(database, now));
}

/**
 * @param {any} database
 * @param {Date} now
 */
function syncAllEventRuleRemindersTx(database, now) {
  if (householdDisabledModules(database).has('calendar')) {
    deletePendingRuleReminders(database);
    return;
  }

  const rules = loadActiveRuleCalendars(database);
  if (!rules.external.size && !rules.subscriptions.size) {
    deletePendingRuleReminders(database);
    return;
  }

  const tz = householdTimeZone(database);
  const today = todayKey(database, now);
  const expandFrom = shiftDateKey(today, -2);
  const expandTo = shiftDateKey(today, REMINDER_WINDOW_DAYS + 1);
  const nowMs = now.getTime();

  const hasProviderStatus = database.prepare('PRAGMA table_info(calendar_events)').all()
    .some((/** @type {any} */ col) => col.name === 'provider_status');
  const notCancelled = hasProviderStatus ? `e.provider_status IS NOT 'CANCELLED'` : '1=1';

  const events = database.prepare(`
    SELECT e.id, e.title, e.start_datetime, e.end_datetime, e.all_day,
           e.recurrence_rule, e.recurrence_parent_id, e.recurrence_id, e.tzid,
           e.external_source, e.calendar_ref_id, e.subscription_id, e.visibility, e.created_by
    FROM calendar_events e
    WHERE ${notCancelled}
      AND (
        e.calendar_ref_id IN (SELECT id FROM external_calendars WHERE reminder_offsets IS NOT NULL)
        OR e.subscription_id IN (SELECT id FROM ics_subscriptions WHERE reminder_offsets IS NOT NULL)
        OR e.recurrence_parent_id IN (
          SELECT id FROM calendar_events
          WHERE calendar_ref_id IN (SELECT id FROM external_calendars WHERE reminder_offsets IS NOT NULL)
             OR subscription_id IN (SELECT id FROM ics_subscriptions WHERE reminder_offsets IS NOT NULL)
        )
      )
      AND (
        (e.recurrence_rule IS NOT NULL AND e.recurrence_rule != '' AND e.recurrence_parent_id IS NULL AND DATE(e.start_datetime) <= ?)
        OR ((e.recurrence_rule IS NULL OR e.recurrence_rule = '' OR e.recurrence_parent_id IS NOT NULL) AND DATE(e.start_datetime) BETWEEN ? AND ?)
      )
  `).all(expandTo, expandFrom, expandTo);

  const masterById = new Map();
  /** @type {any[]} */
  const recurringMasters = [];
  for (const ev of events) {
    if (ev.recurrence_rule && !ev.recurrence_parent_id) {
      masterById.set(ev.id, ev);
      recurringMasters.push(ev);
    }
  }

  const exceptionsByMaster = loadEventExceptions(database, recurringMasters.map((m) => m.id));
  const assigneesByEvent = loadAssigneesByEvent(database, events.map((/** @type {any} */ e) => e.id));

  // Lazy per-user caches for permission and opt-out lookups within this run.
  /** @type {Map<number, boolean>} */
  const canReceiveByUser = new Map();
  /** @type {Map<number, Set<string>>} */
  const mutedByUser = new Map();

  /**
   * @param {number} userId
   * @param {number} sourceEventId
   * @param {string} calendarKey
   */
  const userAllowedForEvent = (userId, sourceEventId, calendarKey) => {
    if (!mutedByUser.has(userId)) {
      const val = readSetting(database, 'calendar_rule_reminders_disabled', userId);
      mutedByUser.set(userId, new Set(Array.isArray(val) ? val : []));
    }
    if (mutedByUser.get(userId)?.has(calendarKey)) return false;

    if (!canReceiveByUser.has(userId)) {
      const actor = actorForUser(database, userId);
      canReceiveByUser.set(
        userId,
        Boolean(actor && authorize(actor, 'receive', { module: 'calendar' }).allowed),
      );
    }
    if (!canReceiveByUser.get(userId)) return false;

    return reminderTargetVisible(database, 'event', sourceEventId, userId);
  };

  const candidates = collectCandidates(database, {
    events, rules, masterById, assigneesByEvent, exceptionsByMaster, expandFrom, expandTo,
  });

  const upsertAnchor = database.prepare(`
    INSERT INTO calendar_rule_reminder_entries (event_id, occurrence_key, user_id, offset_minutes)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(event_id, occurrence_key, user_id, offset_minutes) DO UPDATE SET offset_minutes = excluded.offset_minutes
    RETURNING id
  `);
  const selectAnchor = database.prepare(`
    SELECT id FROM calendar_rule_reminder_entries
    WHERE event_id = ? AND occurrence_key = ? AND user_id = ? AND offset_minutes = ?
  `);
  const selectReminder = database.prepare(`
    SELECT id, remind_at, dismissed, pushed_at
    FROM reminders
    WHERE entity_type = 'event_rule' AND entity_id = ?
  `);
  const insertReminder = database.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('event_rule', ?, ?, ?)
  `);
  const rearmReminder = database.prepare(`
    UPDATE reminders
    SET remind_at = ?, dismissed = 0, pushed_at = NULL
    WHERE id = ?
  `);
  const deletePendingById = database.prepare(`
    DELETE FROM reminders WHERE id = ? AND dismissed = 0 AND pushed_at IS NULL
  `);

  const keepPendingSlots = new Set();

  // A reminder the person holds on the event for the same minute, their own or
  // inherited from its author, already covers the rule.
  const ownReminders = database.prepare(`
    SELECT ${remindAtUtcSql('remind_at')} AS key FROM reminders
    WHERE entity_type = 'event' AND entity_id IN (?, ?) AND created_by = ?
  `);
  const minuteOf = (/** @type {string} */ key) => String(key).slice(0, 16);

  for (const cand of candidates) {
    for (const userId of cand.assignees) {
      if (!userAllowedForEvent(userId, cand.sourceEventId, cand.rule.key)) continue;

      const held = new Set(ownReminders.all(cand.eventId, cand.sourceEventId, userId)
        .map((/** @type {any} */ row) => minuteOf(row.key)));

      for (const offsetMinutes of cand.rule.offsets) {
        const instant = occurrenceReminderInstant(cand.startDatetime, cand.allDay, offsetMinutes, tz);
        if (!instant || held.has(minuteOf(remindAtCompareKey(new Date(instant.ms))))) continue;

        const slotId = slotIdentity(cand.eventId, cand.occurrenceKey, userId, offsetMinutes);
        const existingAnchor = selectAnchor.get(cand.eventId, cand.occurrenceKey, userId, offsetMinutes);

        if (existingAnchor) {
          const existing = selectReminder.get(existingAnchor.id);
          if (existing) {
            if (existing.remind_at === instant.naiveUtc) {
              // Unchanged instant: leave row untouched (dismissed stays dismissed, sent stays sent).
              if (existing.dismissed === 0 && existing.pushed_at === null) {
                keepPendingSlots.add(slotId);
              }
              continue;
            }
            // Instant truly changed (event or occurrence moved).
            if (instant.ms > nowMs) {
              rearmReminder.run(instant.naiveUtc, existing.id);
              // A target marked as served would stay silent at the new time.
              forgetReminderDeliveries(database, existing.id);
              keepPendingSlots.add(slotId);
            } else {
              deletePendingById.run(existing.id);
            }
            continue;
          }
          // Anchor existed with no reminder row (e.g. previous pending row was removed on unassign).
          if (instant.ms > nowMs) {
            insertReminder.run(existingAnchor.id, instant.naiveUtc, userId);
            keepPendingSlots.add(slotId);
          }
          continue;
        }

        // Skip occurrences whose reminder time has already passed (never deliver late).
        if (instant.ms <= nowMs) continue;

        const anchorId = upsertAnchor.get(cand.eventId, cand.occurrenceKey, userId, offsetMinutes).id;
        insertReminder.run(anchorId, instant.naiveUtc, userId);
        keepPendingSlots.add(slotId);
      }
    }
  }

  // Remove any pending rule reminder that is no longer qualifying (unassigned,
  // muted, permission revoked, rule cleared, occurrence cancelled/deleted).
  const pendingRows = database.prepare(`
    SELECT r.id, a.id AS anchor_id, a.event_id, a.occurrence_key, a.user_id, a.offset_minutes
    FROM reminders r
    JOIN calendar_rule_reminder_entries a ON a.id = r.entity_id
    WHERE r.entity_type = 'event_rule' AND r.dismissed = 0 AND r.pushed_at IS NULL
  `).all();
  for (const row of pendingRows) {
    if (!keepPendingSlots.has(slotIdentity(row.event_id, row.occurrence_key, row.user_id, row.offset_minutes))) {
      deletePendingById.run(row.id);
    }
  }

  // Clean up orphaned event_rule reminders whose anchor disappeared.
  database.prepare(`
    DELETE FROM reminders
    WHERE entity_type = 'event_rule'
      AND NOT EXISTS (SELECT 1 FROM calendar_rule_reminder_entries a WHERE a.id = reminders.entity_id)
  `).run();
}
