/**
 * Test: per-synced-calendar reminder rules (#1408)
 *
 * Covers:
 * - Migration 0336 (columns, anchor table, reminders CHECK rebuild with foreignKeysOff + triggers)
 * - Reconciler (single, recurring, all-day 09:00, past skip, dismissed stays dismissed,
 *   unassign removes pending, move re-arms only when future changed, override keeps anchor,
 *   cancelled skip, visibility & module permission gates, household disabled switch,
 *   per-person opt-out, ICS subscriptions, fanOutEventReminders exclusion)
 * - API partial-update regression on PATCH /api/v1/calendar/external-calendars
 * - POST/PATCH /subscriptions reminder_offsets, GET /sync-targets reminderOffsets,
 *   GET /rule-reminder-calendars, derived-type refusal on /reminders
 * - Notification delivery (title resolution, existence guard, cancelled/visibility/permission)
 *
 * Run: npm run test:event-rule-reminders
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';
// @ts-expect-error better-sqlite3-multiple-ciphers ships no type declarations (TS7016)
import Database from 'better-sqlite3-multiple-ciphers';

const dbmod = await import('../server/db.js');
const db = dbmod.get();
const { MIGRATIONS } = dbmod;
const { fanOutEventReminders } = await import('../server/services/event-reminder-fanout.js');
const { processDueNotifications } = await import('../server/services/notifications.js');
const { createNotificationChannelStore } = await import('../server/services/notification-channels.js');
const { ORIGIN_MODULE } = await import('../server/services/reminder-origins.js');
const remindersRouter = (await import('../server/routes/reminders.js')).default;
const { VALID_ENTITY_TYPES } = await import('../server/routes/reminders.js');
const { createCalendarApp } = await import('./calendar-app.js');

// Dynamic import so this test file loads and fails on specific assertions before implementation exists.
const ruleMod = await import('../server/services/event-rule-reminders.js').catch(() => null);

/** @param {any} database @param {Date} now */
function syncRules(database, now) {
  assert.ok(ruleMod?.syncAllEventRuleReminders, 'server/services/event-rule-reminders.js must export syncAllEventRuleReminders');
  return ruleMod.syncAllEventRuleReminders(database, now);
}

const NOW = new Date('2026-06-15T10:00:00Z');

let seq = 0;
/** @param {string} name */
function addUser(name, role = 'member') {
  seq += 1;
  return Number(db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, avatar_color)
     VALUES (?, ?, '$2b$12$x', ?, '#336699') RETURNING id`
  ).get(`${name}_${seq}`, name, role).id);
}

/** @param {string} key @param {string} value */
function setConfig(key, value) {
  db.prepare(`
    INSERT INTO sync_config (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, value);
}

/** @param {number} userId @param {string} key @param {string} value */
function setUserConfig(userId, key, value) {
  db.prepare(`
    INSERT INTO sync_config (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(`${key}:user:${userId}`, value);
}

/** @param {number} eventId @param {number[]} userIds */
function assign(eventId, userIds) {
  db.prepare('DELETE FROM event_assignments WHERE event_id = ?').run(eventId);
  db.prepare('UPDATE calendar_events SET assigned_to = ? WHERE id = ?').run(userIds[0] ?? null, eventId);
  const ins = db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)');
  for (const uid of userIds) ins.run(eventId, uid);
}

/** @param {{ source?: string, externalId: string, name?: string, reminderOffsets?: number[] | null }} opts */
function addExternalCalendar({ source = 'caldav', externalId, name = 'Team', reminderOffsets = null }) {
  return Number(db.prepare(`
    INSERT INTO external_calendars (source, external_id, name, color, reminder_offsets)
    VALUES (?, ?, ?, '#4A90E2', ?) RETURNING id
  `).get(source, externalId, name, reminderOffsets == null ? null : JSON.stringify(reminderOffsets)).id);
}

/** @param {{ name?: string, url?: string, createdBy: number, shared?: number, reminderOffsets?: number[] | null }} opts */
function addIcsSub({ name = 'Club', url = 'https://example.test/club.ics', createdBy, shared = 0, reminderOffsets = null }) {
  return Number(db.prepare(`
    INSERT INTO ics_subscriptions (name, url, color, shared, created_by, reminder_offsets)
    VALUES (?, ?, '#22AA44', ?, ?, ?) RETURNING id
  `).get(name, url, shared ? 1 : 0, createdBy, reminderOffsets == null ? null : JSON.stringify(reminderOffsets)).id);
}

/**
 * @param {{
 *   title?: string, start?: string, end?: string, allDay?: number,
 *   recurrenceRule?: string | null, recurrenceParentId?: number | null, recurrenceId?: string | null,
 *   source?: string, calRefId?: number | null, subId?: number | null,
 *   createdBy: number, visibility?: string, providerStatus?: string | null, tzid?: string | null,
 * }} opts
 */
function addEvent({
  title = 'Meeting',
  start = '2026-06-16T12:00',
  end = '2026-06-16T13:00',
  allDay = 0,
  recurrenceRule = null,
  recurrenceParentId = null,
  recurrenceId = null,
  source = 'caldav',
  calRefId = null,
  subId = null,
  createdBy,
  visibility = 'all',
  providerStatus = null,
  tzid = null,
}) {
  return Number(db.prepare(`
    INSERT INTO calendar_events (
      title, start_datetime, end_datetime, all_day, recurrence_rule,
      recurrence_parent_id, recurrence_id, external_source, calendar_ref_id,
      subscription_id, created_by, visibility, provider_status, tzid
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
  `).get(
    title, start, end, allDay ? 1 : 0, recurrenceRule,
    recurrenceParentId, recurrenceId, source, calRefId,
    subId, createdBy, visibility, providerStatus, tzid,
  ).id);
}

/** @returns {any[]} */
function ruleReminders() {
  return db.prepare(`
    SELECT r.*, a.event_id, a.occurrence_key, a.user_id AS anchor_user_id, a.offset_minutes
    FROM reminders r
    JOIN calendar_rule_reminder_entries a ON a.id = r.entity_id
    WHERE r.entity_type = 'event_rule'
    ORDER BY a.event_id, a.occurrence_key, a.user_id, a.offset_minutes
  `).all();
}

function reset() {
  const tables = [
    'notification_deliveries', 'notification_channels', 'push_subscriptions',
    'reminders', 'calendar_rule_reminder_entries', 'calendar_event_exceptions',
    'event_assignments', 'calendar_events',
    'external_calendar_assignees', 'ics_subscription_assignees',
    'external_calendars', 'caldav_calendar_selection', 'google_calendar_selection',
    'ics_subscriptions', 'caldav_accounts', 'access_permissions',
    'users', 'sync_config',
  ];
  for (const name of tables) {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)) {
      db.prepare(`DELETE FROM ${name}`).run();
    }
  }
  setConfig('household_timezone', 'UTC');
  setConfig('disabled_modules', '[]');
}

describe('migration 0336 & registration', () => {
  it('registers event_rule origin and migration 0336 with foreignKeysOff', () => {
    const m0336 = MIGRATIONS.find((m) => m.version === 336);
    assert.ok(m0336, 'migration 0336 must exist');
    assert.equal(m0336.foreignKeysOff, true);
    assert.ok(VALID_ENTITY_TYPES.includes('event_rule'), 'event_rule must be in VALID_ENTITY_TYPES');
    assert.equal(ORIGIN_MODULE.event_rule, 'calendar');
  });

  it('preserves existing reminders, deliveries, and triggers across rebuild', () => {
    const pre = new Database(':memory:');
    pre.pragma('foreign_keys = ON');
    pre.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY, description TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))`);
    for (const m of MIGRATIONS.filter((x) => x.version < 336)) {
      if (m.foreignKeysOff) pre.pragma('foreign_keys = OFF');
      if (typeof m.up === 'function') m.up(pre); else pre.exec(m.up);
      if (typeof m.afterUp === 'function') m.afterUp(pre);
      if (m.foreignKeysOff) pre.pragma('foreign_keys = ON');
      pre.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)').run(m.version, m.description);
    }
    const uid = Number(pre.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES ('u', 'U', 'x', 'admin') RETURNING id`).get().id);
    const rid = Number(pre.prepare(`INSERT INTO reminders (entity_type, entity_id, remind_at, created_by, pushed_at) VALUES ('task', 7, '2026-06-20T09:00', ?, '2026-06-20T09:00:05Z') RETURNING id`).get(uid).id);
    const mealRid = Number(pre.prepare(`INSERT INTO reminders (entity_type, entity_id, remind_at, created_by, note) VALUES ('meal', 3, '2026-06-20T08:00', ?, 'thaw') RETURNING id`).get(uid).id);
    pre.prepare(`INSERT INTO notification_deliveries (reminder_id, provider, target_key, status, sent_at) VALUES (?, 'webpush', 'user:1', 'sent', '2026-06-20T09:00:06Z')`).run(rid);

    const m0336 = MIGRATIONS.find((m) => m.version === 336);
    assert.ok(m0336, 'migration 0336 must exist');
    pre.pragma('foreign_keys = OFF');
    pre.exec(m0336.up);
    pre.pragma('foreign_keys = ON');

    assert.equal(pre.prepare('SELECT pushed_at FROM reminders WHERE id = ?').get(rid)?.pushed_at, '2026-06-20T09:00:05Z');
    assert.equal(pre.prepare('SELECT status FROM notification_deliveries WHERE reminder_id = ?').get(rid)?.status, 'sent');
    assert.equal(pre.prepare('SELECT note FROM reminders WHERE id = ?').get(mealRid)?.note, 'thaw');
    const triggers = pre.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_reminders_%'").all().map((/** @type {any} */ r) => r.name);
    for (const trg of ['trg_reminders_tasks_ad', 'trg_reminders_events_ad', 'trg_reminders_shopping_move_notices_ad', 'trg_reminders_tasks_due_cleared', 'trg_reminders_meals_ad', 'trg_reminders_calendar_rule_entries_ad']) {
      assert.ok(triggers.includes(trg), `missing trigger ${trg}`);
    }
  });
});

describe('event-rule-reminders reconciler', () => {
  /** @type {number} */ let admin;
  /** @type {number} */ let alice;
  /** @type {number} */ let bob;

  beforeEach(() => {
    reset();
    admin = addUser('Admin', 'admin');
    alice = addUser('Alice');
    bob = addUser('Bob');
  });

  it('creates reminders for single assigned event and skips unassigned events', () => {
    const calId = addExternalCalendar({ externalId: 'https://cal.test/team/', reminderOffsets: [15, 60] });
    const assignedEv = addEvent({ calRefId: calId, createdBy: admin, start: '2026-06-16T12:00', end: '2026-06-16T13:00' });
    assign(assignedEv, [alice, bob]);
    addEvent({ title: 'Unassigned', calRefId: calId, createdBy: admin, start: '2026-06-16T14:00', end: '2026-06-16T15:00' });

    syncRules(db, NOW);
    const rows = ruleReminders();
    assert.equal(rows.length, 4);
    assert.deepEqual(
      rows.map((r) => [r.event_id, r.anchor_user_id, r.offset_minutes, r.remind_at]),
      [
        [assignedEv, alice, 15, '2026-06-16T11:45'],
        [assignedEv, alice, 60, '2026-06-16T11:00'],
        [assignedEv, bob, 15, '2026-06-16T11:45'],
        [assignedEv, bob, 60, '2026-06-16T11:00'],
      ],
    );
  });

  it('anchors all-day events at 09:00 household time', () => {
    setConfig('household_timezone', 'Europe/Berlin'); // UTC+2 in June
    const calId = addExternalCalendar({ externalId: 'https://cal.test/allday/', reminderOffsets: [60] });
    const ev = addEvent({ calRefId: calId, createdBy: admin, start: '2026-06-20', end: '2026-06-20', allDay: 1 });
    assign(ev, [alice]);

    syncRules(db, NOW);
    const rows = ruleReminders();
    assert.equal(rows.length, 1);
    // 09:00 Europe/Berlin (CEST, UTC+2) = 07:00 UTC; minus 60m = 06:00 UTC.
    assert.equal(rows[0].remind_at, '2026-06-20T06:00');
  });

  it('expands recurring events across > 14 day rolling window and skips past occurrences', () => {
    const calId = addExternalCalendar({ externalId: 'https://cal.test/rec/', reminderOffsets: [60] });
    // Daily at 10:30 UTC starting 2 days ago:
    // June 13, 14, 15 (09:30 <= 10:00 NOW) must be skipped; June 16..July 6 (21 days) created.
    const ev = addEvent({
      calRefId: calId,
      createdBy: admin,
      start: '2026-06-13T10:30',
      end: '2026-06-13T11:00',
      recurrenceRule: 'FREQ=DAILY',
    });
    assign(ev, [alice]);

    syncRules(db, NOW);
    const rows = ruleReminders();
    assert.ok(rows.every((r) => `${r.remind_at}Z` > NOW.toISOString()), 'no past occurrence may be created');
    assert.ok(rows.some((r) => r.remind_at.startsWith('2026-06-30T')), 'window must cover past 14 days (20160 min)');
    assert.ok(rows.some((r) => r.remind_at.startsWith('2026-07-05T')), 'window must cover ~21 days');
    assert.ok(!rows.some((r) => r.remind_at.startsWith('2026-06-15T')), 'past reminder time must be skipped');
  });

  it('never recreates dismissed anchor when unchanged', () => {
    const calId = addExternalCalendar({ externalId: 'https://cal.test/dismiss/', reminderOffsets: [60] });
    const ev = addEvent({ calRefId: calId, createdBy: admin, start: '2026-06-16T12:00', end: '2026-06-16T13:00' });
    assign(ev, [alice]);

    syncRules(db, NOW);
    const first = ruleReminders();
    assert.equal(first.length, 1);
    db.prepare('UPDATE reminders SET dismissed = 1 WHERE id = ?').run(first[0].id);

    syncRules(db, NOW);
    const second = ruleReminders();
    assert.equal(second.length, 1);
    assert.equal(second[0].id, first[0].id);
    assert.equal(second[0].dismissed, 1);
  });

  it('removes pending rule reminders when a person is unassigned', () => {
    const calId = addExternalCalendar({ externalId: 'https://cal.test/unassign/', reminderOffsets: [60] });
    const ev = addEvent({ calRefId: calId, createdBy: admin, start: '2026-06-16T12:00', end: '2026-06-16T13:00' });
    assign(ev, [alice, bob]);

    syncRules(db, NOW);
    assert.equal(ruleReminders().length, 2);

    assign(ev, [alice]);
    syncRules(db, NOW);
    const rows = ruleReminders();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].created_by, alice);
  });

  it('updates remind_at and re-arms on move only when instant changed and is still in the future', () => {
    const calId = addExternalCalendar({ externalId: 'https://cal.test/move/', reminderOffsets: [60] });
    const ev = addEvent({ calRefId: calId, createdBy: admin, start: '2026-06-16T12:00', end: '2026-06-16T13:00' });
    assign(ev, [alice]);

    syncRules(db, NOW);
    const r0 = ruleReminders()[0];
    db.prepare('UPDATE reminders SET dismissed = 1 WHERE id = ?').run(r0.id);

    // Move to a different future time -> same anchor, updated remind_at, re-armed (dismissed = 0)
    db.prepare("UPDATE calendar_events SET start_datetime = '2026-06-17T15:00', end_datetime = '2026-06-17T16:00' WHERE id = ?").run(ev);
    syncRules(db, NOW);
    const moved = ruleReminders();
    assert.equal(moved.length, 1);
    assert.equal(moved[0].entity_id, r0.entity_id, 'must keep same anchor');
    assert.equal(moved[0].remind_at, '2026-06-17T14:00');
    assert.equal(moved[0].dismissed, 0);

    // Move into the past (10:30 start -> 09:30 reminder <= 10:00 NOW) -> must NOT stay pending
    db.prepare("UPDATE calendar_events SET start_datetime = '2026-06-15T10:30', end_datetime = '2026-06-15T11:00' WHERE id = ?").run(ev);
    syncRules(db, NOW);
    assert.equal(ruleReminders().filter((r) => r.dismissed === 0 && r.pushed_at === null).length, 0);
  });

  it('keeps anchor when a recurring occurrence is moved via override', () => {
    const calId = addExternalCalendar({ externalId: 'https://cal.test/ovr/', reminderOffsets: [60] });
    const master = addEvent({
      calRefId: calId,
      createdBy: admin,
      start: '2026-06-16T12:00',
      end: '2026-06-16T13:00',
      recurrenceRule: 'FREQ=DAILY;COUNT=2',
    });
    assign(master, [alice]);
    syncRules(db, NOW);
    const initial = ruleReminders();
    assert.equal(initial.length, 2);
    const occ1 = initial.find((r) => r.occurrence_key.startsWith('2026-06-16'));
    assert.ok(occ1, 'first occurrence anchor must exist');
    db.prepare('UPDATE reminders SET dismissed = 1 WHERE id = ?').run(occ1.id);

    // Create exception + override row moving first occurrence to 2026-06-16T16:00
    db.prepare('INSERT INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, ?)').run(master, occ1.occurrence_key);
    const override = addEvent({
      calRefId: calId,
      createdBy: admin,
      start: '2026-06-16T16:00',
      end: '2026-06-16T17:00',
      recurrenceParentId: master,
      recurrenceId: occ1.occurrence_key,
    });
    assign(override, [alice]);

    syncRules(db, NOW);
    const after = ruleReminders();
    const updated = after.find((r) => r.event_id === master && r.occurrence_key === occ1.occurrence_key);
    assert.ok(updated, 'override must reuse original occurrence anchor');
    assert.equal(updated.entity_id, occ1.entity_id);
    assert.equal(updated.remind_at, '2026-06-16T15:00');
    assert.equal(updated.dismissed, 0);
    assert.equal(after.length, 2, 'must not duplicate anchor for moved occurrence');
  });

  it('respects visibility, calendar module permission, disabled module, and cancelled status', () => {
    const calId = addExternalCalendar({ externalId: 'https://cal.test/gates/', reminderOffsets: [60] });
    const priv = addEvent({ title: 'Private', calRefId: calId, createdBy: admin, start: '2026-06-16T12:00', visibility: 'private' });
    assign(priv, [admin, alice]);
    const restricted = addEvent({ title: 'Assignees', calRefId: calId, createdBy: admin, start: '2026-06-16T13:00', visibility: 'assignees' });
    assign(restricted, [alice, bob]);
    const cancelled = addEvent({ title: 'Gone', calRefId: calId, createdBy: admin, start: '2026-06-16T14:00', providerStatus: 'CANCELLED' });
    assign(cancelled, [alice]);

    // Revoke Bob's calendar module permission
    db.prepare(`
      INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
      VALUES ('user', ?, 'module', 'calendar', 'none')
    `).run(String(bob));

    syncRules(db, NOW);
    const rows = ruleReminders();
    assert.deepEqual(
      rows.map((r) => [r.event_id, r.created_by]),
      [
        [priv, admin],      // Alice cannot see admin's private event
        [restricted, alice], // Bob has calendar:none
      ],
    );

    setConfig('disabled_modules', JSON.stringify(['calendar']));
    syncRules(db, NOW);
    assert.equal(ruleReminders().filter((r) => r.dismissed === 0 && r.pushed_at === null).length, 0);
  });

  it('respects per-person opt-out for external calendars and ICS subscriptions', () => {
    const calId = addExternalCalendar({ externalId: 'https://cal.test/mute/', reminderOffsets: [60] });
    const subId = addIcsSub({ name: 'School', createdBy: admin, shared: 1, reminderOffsets: [1440] });
    const ev1 = addEvent({ calRefId: calId, createdBy: admin, start: '2026-06-16T12:00' });
    const ev2 = addEvent({ source: 'ics', subId, createdBy: admin, start: '2026-06-18T12:00' });
    assign(ev1, [alice, bob]);
    assign(ev2, [alice, bob]);

    setUserConfig(alice, 'calendar_rule_reminders_disabled', JSON.stringify([`ext:${calId}`]));
    setUserConfig(bob, 'calendar_rule_reminders_disabled', JSON.stringify([`sub:${subId}`]));

    syncRules(db, NOW);
    const rows = ruleReminders();
    assert.deepEqual(
      rows.map((r) => [r.event_id, r.created_by]),
      [
        [ev1, bob],
        [ev2, alice],
      ],
    );
  });

});

describe('event-rule-reminders against what changes under a rule', () => {
  /** @type {number} */ let admin;
  /** @type {number} */ let alice;
  /** @type {number} */ let bob;

  beforeEach(() => {
    reset();
    admin = addUser('Admin', 'admin');
    alice = addUser('Alice');
    bob = addUser('Bob');
  });

  it('forgets what was already delivered when a moved event rings again', () => {
    const calId = addExternalCalendar({ externalId: 'https://cal.test/resend/', reminderOffsets: [60] });
    const ev = addEvent({ calRefId: calId, createdBy: admin, start: '2026-06-16T12:00', end: '2026-06-16T13:00' });
    assign(ev, [alice]);
    syncRules(db, NOW);
    const [row] = ruleReminders();
    db.prepare("UPDATE reminders SET pushed_at = '2026-06-16T11:00:05Z' WHERE id = ?").run(row.id);
    db.prepare(`INSERT INTO notification_deliveries (reminder_id, provider, target_key, status, sent_at)
                VALUES (?, 'webpush', 'user:1', 'sent', '2026-06-16T11:00:06Z')`).run(row.id);

    db.prepare("UPDATE calendar_events SET start_datetime = '2026-06-17T12:00' WHERE id = ?").run(ev);
    syncRules(db, new Date('2026-06-16T11:30:00Z'));

    assert.equal(ruleReminders()[0].pushed_at, null);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notification_deliveries WHERE reminder_id = ?').get(row.id).n, 0);
  });

  it('adds no second reminder at a time the person set themselves, and leaves theirs alone', () => {
    const calId = addExternalCalendar({ externalId: 'https://cal.test/own/', reminderOffsets: [15, 60] });
    const ev = addEvent({ calRefId: calId, createdBy: admin, start: '2026-06-16T12:00', end: '2026-06-16T13:00' });
    assign(ev, [alice, bob]);
    const own = Number(db.prepare(`INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
      VALUES ('event', ?, '2026-06-16T11:00:00Z', ?) RETURNING id`).get(ev, alice).id);
    const slots = () => ruleReminders().map((r) => [r.anchor_user_id, r.offset_minutes]);

    syncRules(db, NOW);
    assert.deepEqual(slots(), [[alice, 15], [bob, 15], [bob, 60]]);
    assert.equal(db.prepare('SELECT remind_at FROM reminders WHERE id = ?').get(own).remind_at, '2026-06-16T11:00:00Z');

    db.prepare('DELETE FROM reminders WHERE id = ?').run(own);
    syncRules(db, NOW);
    assert.deepEqual(slots(), [[alice, 15], [alice, 60], [bob, 15], [bob, 60]]);
  });

  it('follows a changed and a removed rule', () => {
    const calId = addExternalCalendar({ externalId: 'https://cal.test/change/', reminderOffsets: [60] });
    const ev = addEvent({ calRefId: calId, createdBy: admin });
    assign(ev, [alice]);
    syncRules(db, NOW);

    db.prepare("UPDATE external_calendars SET reminder_offsets = '[15]' WHERE id = ?").run(calId);
    syncRules(db, NOW);
    assert.deepEqual(ruleReminders().map((r) => r.offset_minutes), [15]);

    db.prepare('UPDATE external_calendars SET reminder_offsets = NULL WHERE id = ?').run(calId);
    syncRules(db, NOW);
    assert.deepEqual(ruleReminders(), []);
  });

  it('keeps a zoned series at its wall time across a clock change and skips an excluded date', () => {
    setConfig('household_timezone', 'Europe/Berlin');
    const calId = addExternalCalendar({ externalId: 'https://cal.test/dst/', reminderOffsets: [60] });
    // Mondays 09:00 Berlin; the clocks go back on 25 October 2026.
    const ev = addEvent({
      calRefId: calId, createdBy: admin, start: '2026-10-19T07:00:00Z', end: '2026-10-19T08:00:00Z',
      recurrenceRule: 'FREQ=WEEKLY;COUNT=3', tzid: 'Europe/Berlin',
    });
    assign(ev, [alice]);
    db.prepare("INSERT INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, '2026-11-02T08:00:00Z')").run(ev);

    syncRules(db, new Date('2026-10-18T10:00:00Z'));
    syncRules(db, new Date('2026-10-18T10:00:00Z'));

    assert.deepEqual(ruleReminders().map((r) => r.remind_at), ['2026-10-19T06:00', '2026-10-26T07:00']);
  });

  it('keeps event_rule completely out of fanOutEventReminders', () => {
    const calId = addExternalCalendar({ externalId: 'https://cal.test/fanout/', reminderOffsets: [60] });
    const ev = addEvent({ calRefId: calId, createdBy: admin, start: '2026-06-16T12:00' });
    assign(ev, [admin, alice]);

    syncRules(db, NOW);
    const before = ruleReminders();
    assert.equal(before.length, 2);

    fanOutEventReminders(db, ev, admin);
    const after = ruleReminders();
    assert.deepEqual(after.map((r) => r.id), before.map((r) => r.id));
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM reminders WHERE entity_type = 'event'").get().c, 0);
  });
});

describe('event-rule-reminders cleanup & delivery', () => {
  /** @type {number} */ let admin;
  /** @type {number} */ let alice;

  beforeEach(() => {
    reset();
    admin = addUser('Admin', 'admin');
    alice = addUser('Alice');
  });

  it('cascades anchor deletion and removes reminders when an event is deleted', () => {
    const calId = addExternalCalendar({ externalId: 'https://cal.test/del/', reminderOffsets: [60] });
    const ev = addEvent({ calRefId: calId, createdBy: admin, start: '2026-06-16T12:00' });
    assign(ev, [alice]);
    syncRules(db, NOW);
    assert.equal(ruleReminders().length, 1);

    db.prepare('DELETE FROM calendar_events WHERE id = ?').run(ev);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM calendar_rule_reminder_entries').get().c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM reminders WHERE entity_type = 'event_rule'").get().c, 0);
  });

  it('delivers due event_rule reminders with the event title via processDueNotifications', async () => {
    const calId = addExternalCalendar({ externalId: 'https://cal.test/push/', reminderOffsets: [60] });
    const ev = addEvent({ title: 'Piano Lesson', calRefId: calId, createdBy: admin, start: '2026-06-15T12:00', end: '2026-06-15T13:00' });
    assign(ev, [alice]);
    db.prepare('INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)')
      .run(alice, 'https://push.test/alice', 'p', 'a');

    syncRules(db, NOW);
    /** @type {Array<{ userId: number, payload: any }>} */
    const sent = [];
    const pushService = /** @type {any} */ ({
      async sendPushToUser(/** @type {any} */ _conn, /** @type {number} */ userId, /** @type {any} */ payload) {
        sent.push({ userId, payload });
        return 1;
      },
    });
    const later = new Date('2026-06-15T11:05:00Z');
    await processDueNotifications(db, {
      pushService,
      channelStore: createNotificationChannelStore({ db }),
      now: later,
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].userId, alice);
    assert.equal(sent[0].payload.body, 'Piano Lesson');
    assert.equal(sent[0].payload.url, '/calendar');
  });
});

describe('API contracts & partial-update regression', () => {
  /** @type {number} */ let admin;
  /** @type {number} */ let alice;

  /** @param {number} userId */
  async function startApp(userId, role = 'member') {
    const app = await createCalendarApp({
      mount: ['calendar'],
      auth: (req, _res, next) => {
        req.authUserId = userId;
        req.authRole = role;
        req.authScopes = null;
        req.session = { userId, role };
        req.sessionModuleAccess = {};
        next();
      },
    });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
    const port = addr.port;
    return {
      /** @param {string} method @param {string} path @param {any} [body] */
      async request(method, path, body) {
        const res = await fetch(`http://127.0.0.1:${port}${path}`, {
          method,
          headers: body !== undefined ? { 'content-type': 'application/json' } : {},
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const text = await res.text();
        return { status: res.status, body: text ? JSON.parse(text) : null };
      },
      close: () => server.close(),
    };
  }

  beforeEach(() => {
    reset();
    admin = addUser('Admin', 'admin');
    alice = addUser('Alice');
  });

  it('PATCH /external-calendars keeps reminder_offsets when updating assignees and vice versa', async () => {
    const calId = addExternalCalendar({ externalId: 'https://cal.test/patch/', name: 'PatchCal' });
    const app = await startApp(admin, 'admin');
    try {

    // 1. Set assignees only
    let res = await app.request('PATCH', '/api/v1/calendar/external-calendars', {
      source: 'caldav', external_id: 'https://cal.test/patch/', default_assignee_user_ids: [alice],
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.default_assignee_user_ids, [alice]);

    // 2. Set reminder_offsets only -> assignees MUST remain [alice]
    res = await app.request('PATCH', '/api/v1/calendar/external-calendars', {
      source: 'caldav', external_id: 'https://cal.test/patch/', reminder_offsets: [15, 60],
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.default_assignee_user_ids, [alice], 'sending reminder_offsets must not clear assignees');
    assert.deepEqual(res.body.data.reminder_offsets, [15, 60]);

    // 3. Update assignees only -> reminder_offsets MUST remain [15, 60]
    res = await app.request('PATCH', '/api/v1/calendar/external-calendars', {
      source: 'caldav', external_id: 'https://cal.test/patch/', default_assignee_user_ids: [],
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.default_assignee_user_ids, []);
    assert.deepEqual(res.body.data.reminder_offsets, [15, 60], 'sending assignees must not clear reminder_offsets');

    // 4. Reject invalid offset
    res = await app.request('PATCH', '/api/v1/calendar/external-calendars', {
      source: 'caldav', external_id: 'https://cal.test/patch/', reminder_offsets: [42],
    });
    assert.equal(res.status, 400);

    // 5. Reject body with neither assignees nor reminder_offsets
    res = await app.request('PATCH', '/api/v1/calendar/external-calendars', {
      source: 'caldav', external_id: 'https://cal.test/patch/',
    });
    assert.equal(res.status, 400);

    // 6. Clear reminder_offsets with null
    res = await app.request('PATCH', '/api/v1/calendar/external-calendars', {
      source: 'caldav', external_id: 'https://cal.test/patch/', reminder_offsets: null,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.reminder_offsets, []);
    assert.equal(db.prepare('SELECT reminder_offsets FROM external_calendars WHERE id = ?').get(calId).reminder_offsets, null);
    } finally {
      app.close();
    }
  });

  it('PATCH /subscriptions/:id accepts reminder_offsets and preserves when omitted', async () => {
    const subId = addIcsSub({ name: 'Music', createdBy: alice, shared: 0 });
    const app = await startApp(alice, 'member');
    try {

    let res = await app.request('PATCH', `/api/v1/calendar/subscriptions/${subId}`, {
      reminder_offsets: [60, 1440],
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.reminder_offsets, [60, 1440]);

    res = await app.request('PATCH', `/api/v1/calendar/subscriptions/${subId}`, {
      name: 'Music Lessons',
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.reminder_offsets, [60, 1440]);
    } finally {
      app.close();
    }
  });

  it('GET /sync-targets includes reminderOffsets next to defaultAssigneeUserId', async () => {
    const accId = Number(db.prepare(`
      INSERT INTO caldav_accounts (name, caldav_url, username, password)
      VALUES ('Home', 'https://dav.test/', 'u', 'p') RETURNING id
    `).get().id);
    db.prepare(`
      INSERT INTO caldav_calendar_selection (account_id, calendar_url, calendar_name, enabled, writable)
      VALUES (?, 'https://dav.test/work/', 'Work', 1, 1)
    `).run(accId);
    addExternalCalendar({ source: 'caldav', externalId: 'https://dav.test/work/', name: 'Work', reminderOffsets: [15, 1440] });

    const app = await startApp(alice, 'member');
    try {
      const res = await app.request('GET', '/api/v1/calendar/sync-targets');
      assert.equal(res.status, 200);
      const cal = res.body.data.caldav.find((/** @type {any} */ c) => c.calendarUrl === 'https://dav.test/work/');
      assert.ok(cal);
      assert.deepEqual(cal.reminderOffsets, [15, 1440]);
    } finally {
      app.close();
    }
  });

  it('GET /rule-reminder-calendars lists only calendars with active rules visible to caller', async () => {
    addExternalCalendar({ source: 'caldav', externalId: 'https://dav.test/a/', name: 'With Rule', reminderOffsets: [60] });
    addExternalCalendar({ source: 'caldav', externalId: 'https://dav.test/b/', name: 'No Rule', reminderOffsets: null });
    addIcsSub({ name: 'Shared Sub', createdBy: admin, shared: 1, reminderOffsets: [1440] });
    addIcsSub({ name: 'Private Admin Sub', createdBy: admin, shared: 0, reminderOffsets: [60] });

    const app = await startApp(alice, 'member');
    try {
      const res = await app.request('GET', '/api/v1/calendar/rule-reminder-calendars');
      assert.equal(res.status, 200);
      const names = res.body.data.map((/** @type {any} */ c) => c.name).sort();
      assert.deepEqual(names, ['Shared Sub', 'With Rule']);
    } finally {
      app.close();
    }
  });

  it('refuses event_rule on POST /api/v1/reminders as derived', async () => {
    const app = express();
    app.use(express.json());
    app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {any} */ next) => {
      req.authUserId = alice;
      req.authScopes = null;
      req.session = { userId: alice };
      req.sessionModuleAccess = {};
      next();
    });
    app.use('/api/v1/reminders', remindersRouter);
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/reminders`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ entity_type: 'event_rule', entity_id: 1, remind_at: '2026-06-16T12:00' }),
      });
      assert.equal(res.status, 400);
      const body = await res.json();
      assert.match(body.error, /derived/i, 'must reject event_rule as derived rather than unknown type');
    } finally {
      server.close();
    }
  });
});
