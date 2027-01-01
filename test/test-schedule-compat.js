/**
 * Test: a household without plans, subjects, day changes or own times gets the
 * same answers as before from every reader of the schedule.
 *
 * test/fixtures/schedule-compat.json was recorded with this file before plans
 * existed and matches the answers of v2.104.0. It is never rewritten to make a
 * change pass. Record again only when a change to today's answers is wanted:
 *   SCHEDULE_COMPAT_WRITE=1 npm run test:schedule-compat
 * Readers: the read routes of /schedule, the ICS feed, the reminder sync and the
 * dashboard's own-shift slice. Calendar, tiles and wall display read
 * GET /schedule/entries, covered by its comparison.
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';

// The feed and the reminder window start "today".
const NOW = new Date('2027-01-04T05:00:00Z');
mock.timers.enable({ apis: ['Date'], now: NOW });

const dbmod = await import('../server/db.js');
const { default: scheduleRouter } = await import('../server/routes/schedule.js');
const { default: extrasRouter } = await import('../server/routes/schedule-extras.js');
const { buildScheduleFeed } = await import('../server/services/schedule-ics.js');
const { syncAllScheduleReminders } = await import('../server/services/schedule-reminders.js');
const { scheduleOverviewSlice } = await import('../server/services/schedule-slices.ts');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const db = dbmod.get();

const run = (/** @type {any} */ sql, /** @type {any[]} */ ...args) => Number(db.prepare(sql).run(...args).lastInsertRowid);
const setting = (/** @type {any} */ key, /** @type {any} */ value) => run('INSERT INTO sync_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
setting('household_timezone', 'Europe/Berlin');
setting('disabled_modules', '[]');
// Holidays are configured and cached: without plans nothing may pause.
setting('holiday_country', 'DE');
setting('holiday_show_public', '1');
setting('holiday_show_school', '1');
run("INSERT INTO holiday_cache (type, country, start_date, end_date, name, year) VALUES ('public', 'DE', '2027-01-06', '2027-01-06', 'Epiphany', 2027)");
run("INSERT INTO holiday_cache (type, country, subdivision, start_date, end_date, name, year) VALUES ('school', 'DE', '', '2026-12-23', '2027-01-08', 'Winter', 2027)");

const user = (/** @type {any} */ name, /** @type {any} */ role) => run("INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, 'x', ?)", name, name, role);
const alex = user('alex', 'admin');
const sam = user('sam', 'member');

const type = (/** @type {any} */ name, /** @type {any} */ code, /** @type {any} */ start, /** @type {any} */ end) => run('INSERT INTO schedule_shift_types (name, short_code, start_time, end_time, color) VALUES (?, ?, ?, ?, ?)', name, code, start, end, '#123456');
const early = type('Early', 'E', '06:00', '14:00');
const night = type('Night', 'N', '22:00', '06:00');
const holiday = type('Holiday', 'H', null, null);
const lesson = type('1st lesson', '1', '08:00', '08:45');
const subject = run("INSERT INTO schedule_custom_fields (name) VALUES ('Subject')");
run('INSERT INTO schedule_shift_type_fields (shift_type_id, custom_field_id, position, show_in_overlay) VALUES (?, ?, 0, 1)', lesson, subject);
const value = (/** @type {any} */ kind, /** @type {any} */ id, /** @type {any} */ text) => run('INSERT INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value) VALUES (?, ?, ?, ?)', kind, id, subject, text);

const pattern = (/** @type {any} */ userId, /** @type {any} */ name, /** @type {any} */ anchor, /** @type {any} */ length) => run('INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length) VALUES (?, ?, ?, ?)', userId, name, anchor, length);
const day = (/** @type {any} */ patternId, /** @type {any} */ position, /** @type {any} */ typeId) => run('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, ?, ?)', patternId, position, typeId);
const shifts = pattern(alex, 'Shifts', '2026-12-28', 4);
day(shifts, 0, early); day(shifts, 1, night); day(shifts, 2, null);
const timetable = pattern(sam, 'Timetable', '2026-12-28', 7);
value('pattern_day', day(timetable, 0, lesson), 'Maths');
day(timetable, 0, early);
value('pattern_day', day(timetable, 2, lesson), 'English');

run('INSERT INTO schedule_overrides (user_id, date_key, shift_type_id, note) VALUES (?, ?, ?, ?)', alex, '2027-01-07', holiday, 'trip');
run('INSERT INTO schedule_overrides (user_id, date_key, shift_type_id) VALUES (?, ?, NULL)', sam, '2027-01-04');
value('override', run('INSERT INTO schedule_overrides (user_id, date_key, shift_type_id) VALUES (?, ?, ?)', sam, '2027-01-05', lesson), 'Art');
run('INSERT INTO schedule_extra_shifts (user_id, date_key, shift_type_id, note, reminder_offset_minutes) VALUES (?, ?, ?, ?, ?)', alex, '2027-01-04', night, 'on call', 30);
run('INSERT INTO schedule_extra_shifts (user_id, date_key, shift_type_id) VALUES (?, ?, ?)', sam, '2027-01-06', holiday);
run('UPDATE users SET schedule_reminder_offset_minutes = 45 WHERE id IN (?, ?)', alex, sam);

const app = express();
app.use(express.json());
app.use(defaultEmptyBody);
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {any} */ next) => { req.authUserId = alex; req.authRole = 'admin'; req.sessionModuleAccess = null; req.authScopes = null; next(); });
app.use('/api/v1/schedule/extras', extrasRouter);
app.use('/api/v1/schedule', scheduleRouter);

const stripStamps = (/** @type {any} */ json) => JSON.parse(JSON.stringify(json, (key, v) => (key === 'created_at' || key === 'updated_at' ? undefined : v)));

async function answers() {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.on('listening', resolve));
  const get = async (/** @type {any} */ path) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/schedule${path}`);
    assert.equal(res.status, 200, path);
    return res.json();
  };
  /** @type {Record<string, any>} */
  const out = {};
  const range = 'from=2026-12-20&to=2027-01-31';
  for (const path of [`/entries?${range}`, `/entries?${range}&user_id=${alex}`, `/entries?${range}&user_id=${sam}`,
    '/shift-types', '/custom-fields', '/patterns', `/patterns/${timetable}/days`, '/overrides', '/extras', '/household-members']) {
    out[path] = await get(path);
  }
  server.close();
  syncAllScheduleReminders(db, NOW);
  out.reminders = db.prepare(`
    SELECT r.entity_type, r.created_by, r.remind_at, COALESCE(a.date_key, x.date_key) AS date_key
    FROM reminders r
    LEFT JOIN schedule_reminder_entries a ON r.entity_type = 'schedule_entry' AND a.id = r.entity_id
    LEFT JOIN schedule_extra_shifts x ON r.entity_type = 'schedule_extra_entry' AND x.id = r.entity_id
    ORDER BY r.created_by, r.remind_at, r.entity_type, r.entity_id
  `).all();
  for (const id of [alex, sam]) {
    out[`feed ${id}`] = buildScheduleFeed(db, id, NOW).split('\r\n');
    for (const today of ['2027-01-04', '2027-01-05', '2027-01-07']) {
      out[`dashboard ${id} ${today}`] = scheduleOverviewSlice(db, /** @type {any} */ (null), { today, zone: 'UTC', now: NOW }, { userId: id });
    }
  }
  return stripStamps(out);
}

const fixture = new URL('./fixtures/schedule-compat.json', import.meta.url);

test('without the new data every schedule reader answers as before', async () => {
  const actual = await answers();
  if (process.env.SCHEDULE_COMPAT_WRITE === '1') {
    mkdirSync(new URL('./fixtures/', import.meta.url), { recursive: true });
    writeFileSync(fixture, `${JSON.stringify(actual, null, 1)}\n`);
  }
  const expected = JSON.parse(readFileSync(fixture, 'utf8'));
  assert.deepEqual(Object.keys(actual), Object.keys(expected));
  for (const key of Object.keys(expected)) assert.deepEqual(actual[key], expected[key], key);
  // The fixture must say something, or the comparison proves nothing.
  assert.ok(expected.reminders.length > 3);
  assert.ok(expected[`feed ${sam}`].some((/** @type {any} */ line) => line.startsWith('UID:')));
});
