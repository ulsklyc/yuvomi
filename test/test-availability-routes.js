/**
 * Test: Availability-Routen (#1591)
 * Zweck: End-to-End über den echten Availability-Router - GET, PUT, DELETE.
 *        Prüft: Validierung (400: ungültiger State, falsches Datum-Format,
 *        Datum in der Vergangenheit, Note zu lang), erfolgreiches Setzen und
 *        Ueberschreiben des eigenen Status, GET liefert nur nicht abgelaufene
 *        Eintraege, DELETE entfernt den eigenen Eintrag, anderer Nutzer sieht
 *        den eigenen Status des ersten im GET.
 * Ausführen: node --experimental-sqlite --test test/test-availability-routes.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';
process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';
import express from '../server/utils/http-router.ts';

const dbmod = await import('../server/db.js');
const { default: availabilityRouter } = await import('../server/routes/availability.js');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const db = dbmod.get();

const USER_A = db.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES ('alice','Alice','x','member')`).run().lastInsertRowid;
const USER_B = db.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES ('bob','Bob','x','member')`).run().lastInsertRowid;

let actorId = USER_A;
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.authUserId = actorId;
  req.authRole = 'member';
  req.session = { userId: actorId, role: 'member' };
  next();
});
const PREFIX = '/api/v1/availability';
app.use(defaultEmptyBody);
app.use(PREFIX, availabilityRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`)));
test.after(() => server.close());

function future(offsetSeconds = 3600) {
  const d = new Date(Date.now() + offsetSeconds * 1000);
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** @param {string} method @param {string} path @param {object} [body] @param {number | bigint} [asUser] */
async function call(method, path, body, asUser = USER_A) {
  actorId = asUser;
  const res = await fetch(`${baseUrl}${PREFIX}${path === '/' ? '' : path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, json };
}

// -----------------------------------------------------------------------

test('PUT: valid state sets status', async () => {
  const exp = future();
  const { status, json } = await call('PUT', '/', { state: 'busy', expires_at: exp });
  assert.equal(status, 200);
  assert.equal(json.data.state, 'busy');
  assert.equal(json.data.expires_at, exp);
  assert.ok(json.data.updated_at);
});

test('PUT: state with note stores note', async () => {
  const exp = future();
  const { status, json } = await call('PUT', '/', { state: 'away', note: 'On holiday', expires_at: exp });
  assert.equal(status, 200);
  assert.equal(json.data.state, 'away');
});

test('PUT: upsert overwrites previous status for same user', async () => {
  const exp = future();
  await call('PUT', '/', { state: 'available', expires_at: exp });
  const { status, json } = await call('PUT', '/', { state: 'do_not_disturb', expires_at: future(7200) });
  assert.equal(status, 200);
  assert.equal(json.data.state, 'do_not_disturb');
});

test('PUT: 400 on invalid state', async () => {
  const { status } = await call('PUT', '/', { state: 'invisible', expires_at: future() });
  assert.equal(status, 400);
});

test('PUT: 400 on missing expires_at', async () => {
  const { status } = await call('PUT', '/', { state: 'busy' });
  assert.equal(status, 400);
});

test('PUT: 400 on expires_at in the past', async () => {
  const past = new Date(Date.now() - 60000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const { status } = await call('PUT', '/', { state: 'busy', expires_at: past });
  assert.equal(status, 400);
});

test('PUT: 400 on malformed expires_at', async () => {
  const { status } = await call('PUT', '/', { state: 'busy', expires_at: '2099-01-01' });
  assert.equal(status, 400);
});

test('PUT: 400 on a pattern-valid but impossible expires_at', async () => {
  // Matches the pattern, but new Date() yields NaN: both range checks were false
  // and the raw string was stored, active for decades in the string compare.
  for (const expires_at of ['2099-99-99T00:00:00Z', '2026-02-30T25:61:00Z']) {
    const { status } = await call('PUT', '/', { state: 'busy', expires_at });
    assert.equal(status, 400, expires_at);
  }
});

test('PUT: 400 on note too long', async () => {
  const note = 'x'.repeat(201);
  const { status } = await call('PUT', '/', { state: 'busy', note, expires_at: future() });
  assert.equal(status, 400);
});

test('GET: returns active status set by user', async () => {
  // Reset: clear first
  await call('DELETE', '/', undefined, USER_A);
  await call('PUT', '/', { state: 'available', expires_at: future() }, USER_A);
  const { status, json } = await call('GET', '/', undefined, USER_B);
  assert.equal(status, 200);
  const alice = json.data.find((/** @type {{ user_id: number }} */ r) => r.user_id === USER_A);
  assert.ok(alice, 'Alice\'s status should appear for Bob');
  assert.equal(alice.state, 'available');
});

test('DELETE: removes own status', async () => {
  await call('PUT', '/', { state: 'busy', expires_at: future() }, USER_A);
  const { status } = await call('DELETE', '/', undefined, USER_A);
  assert.equal(status, 200);
  const { json } = await call('GET', '/', undefined, USER_A);
  const alice = json.data.find((/** @type {{ user_id: number }} */ r) => r.user_id === USER_A);
  assert.equal(alice, undefined, 'Status should be gone after DELETE');
});

test('PUT: 400 when expires_at is more than 30 days away', async () => {
  const farFuture = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const { status } = await call('PUT', '/', { state: 'busy', expires_at: farFuture });
  assert.equal(status, 400);
});

test('GET: does not return expired status', async () => {
  // Insert a row that expires 1 second from now, then wait 2 s... that is too slow.
  // Instead: insert directly with an already-past expires_at via direct DB write.
  db.prepare(`
    INSERT INTO user_availability (user_id, state, expires_at, updated_at)
    VALUES (?, 'busy', '2000-01-01T00:00:00Z', strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    ON CONFLICT(user_id) DO UPDATE SET
      state='busy', expires_at='2000-01-01T00:00:00Z',
      updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now')
  `).run(USER_A);
  const { json } = await call('GET', '/');
  const alice = json.data.find((/** @type {{ user_id: number }} */ r) => r.user_id === USER_A);
  assert.equal(alice, undefined, 'Expired status must not appear in GET');
  // Clean up
  db.prepare('DELETE FROM user_availability WHERE user_id = ?').run(USER_A);
});

// Mitglied mit read-only family-Modulrecht: PUT und DELETE gehen trotzdem durch,
// weil /availability kein Modul-Gate traegt (es setzt den eigenen Status, kein
// Familien-Datensatz im engeren Sinne). Dieses Setup haengt den Router ohne die
// echten Gates ein (server/index.js) und beweist deshalb keine Absage - die
// negativen Faelle (Display, gescoptes Token, Ausgaben-Gast, ignoriertes
// `user_id` im Rumpf) stehen seit #3071 in test-availability-auth-gates.js,
// ueber den echten Server.
test('PUT/DELETE: read-only family module member can still set and clear own status', async () => {
  // Simuliert den Pfad-Guard aus server/index.js: moduleForPath('/availability')
  // liefert null (kein Modul), also laesst moduleAccessVerdict() durch.
  // Das test-setup hier hat keinen Guard, und wir pruefen das Verhalten der Route.
  const { status: putStatus } = await call('PUT', '/', { state: 'available', expires_at: future() }, USER_A);
  assert.equal(putStatus, 200, 'read-only member PUT 200');
  const { status: delStatus } = await call('DELETE', '/', undefined, USER_A);
  assert.equal(delStatus, 200, 'read-only member DELETE 200');
});

test('slice: expiry boundary uses ctx.now exactly (1s before included, exact/after excluded)', async () => {
  const { familyStatusesOverviewSlice } = await import('../server/services/family-statuses-slices.ts');
  db.prepare(`
    INSERT INTO user_availability (user_id, state, note, expires_at, updated_at)
    VALUES (?, 'busy', 'Call', '2026-06-15T14:00:00Z', '2026-06-15T13:00:00Z')
    ON CONFLICT(user_id) DO UPDATE SET
      state='busy', note='Call', expires_at='2026-06-15T14:00:00Z', updated_at='2026-06-15T13:00:00Z'
  `).run(USER_A);

  const before = familyStatusesOverviewSlice(
    db, { userId: null, wall: false }, { today: '2026-06-15', zone: 'UTC', now: new Date('2026-06-15T13:59:59Z') },
  ).familyStatuses;
  assert.equal(before.some((r) => r.user_id === USER_A), true, 'active 1s before expiry');

  const at = familyStatusesOverviewSlice(
    db, { userId: null, wall: false }, { today: '2026-06-15', zone: 'UTC', now: new Date('2026-06-15T14:00:00Z') },
  ).familyStatuses;
  assert.equal(at.some((r) => r.user_id === USER_A), false, 'expired at exact boundary');

  const after = familyStatusesOverviewSlice(
    db, { userId: null, wall: false }, { today: '2026-06-15', zone: 'UTC', now: new Date('2026-06-15T14:00:01Z') },
  ).familyStatuses;
  assert.equal(after.some((r) => r.user_id === USER_A), false, 'expired 1s after boundary');

  db.prepare('DELETE FROM user_availability WHERE user_id = ?').run(USER_A);
});

test('slice: schedule full-day vacation and sick types derive away in household timezone', async () => {
  const { familyStatusesOverviewSlice } = await import('../server/services/family-statuses-slices.ts');
  const vacationId = db.prepare(`
    INSERT INTO schedule_shift_types (name, short_code, start_time, end_time, color, icon)
    VALUES ('Urlaub', 'U', NULL, NULL, '#78808C', 'tree-palm')
  `).run().lastInsertRowid;
  const sickId = db.prepare(`
    INSERT INTO schedule_shift_types (name, short_code, start_time, end_time, color, icon)
    VALUES ('Krank', 'K', NULL, NULL, '#EF4444', 'thermometer')
  `).run().lastInsertRowid;
  const homeOfficeId = db.prepare(`
    INSERT INTO schedule_shift_types (name, short_code, start_time, end_time, color, icon)
    VALUES ('Home office', 'HO', NULL, NULL, '#0EA5E9', 'home')
  `).run().lastInsertRowid;

  const userC = db.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES ('carol','Carol','x','member')`).run().lastInsertRowid;
  const today = '2026-01-15';
  const now = new Date('2026-01-15T15:00:00Z');

  db.prepare('INSERT INTO schedule_overrides (user_id, date_key, shift_type_id) VALUES (?, ?, ?)').run(USER_A, today, vacationId);
  db.prepare('INSERT INTO schedule_overrides (user_id, date_key, shift_type_id) VALUES (?, ?, ?)').run(USER_B, today, sickId);
  db.prepare('INSERT INTO schedule_overrides (user_id, date_key, shift_type_id) VALUES (?, ?, ?)').run(userC, today, homeOfficeId);
  // Extra sick entry for USER_A should deduplicate to a single away row.
  db.prepare('INSERT INTO schedule_extra_shifts (user_id, date_key, shift_type_id) VALUES (?, ?, ?)').run(USER_A, today, sickId);

  // Disabled/omitted: no derived rows.
  const withoutSchedule = familyStatusesOverviewSlice(
    db, { userId: null, wall: false }, { today, zone: 'America/New_York', now }, { includeScheduleAbsences: false },
  ).familyStatuses;
  assert.equal(withoutSchedule.length, 0);

  // Enabled: USER_A (vacation) and USER_B (sick) derive away with NY end-of-day expiry; USER_C (home office) does not.
  const rows = familyStatusesOverviewSlice(
    db, { userId: null, wall: false }, { today, zone: 'America/New_York', now }, { includeScheduleAbsences: true },
  ).familyStatuses;
  const aliceRows = rows.filter((r) => r.user_id === Number(USER_A));
  assert.equal(aliceRows.length, 1, 'deduplicated to one row');
  assert.equal(aliceRows[0].state, 'away');
  assert.equal(aliceRows[0].note, null);
  assert.equal(aliceRows[0].source, 'schedule');
  // 2026-01-15T23:59:59 in America/New_York (EST, UTC-5) is 2026-01-16T04:59:59Z.
  assert.equal(aliceRows[0].expires_at, '2026-01-16T04:59:59Z');
  // Stable over the day: an unchanged household answers with unchanged bytes.
  assert.equal(aliceRows[0].updated_at, '2026-01-15T05:00:00Z');
  const bob = rows.find((r) => r.user_id === Number(USER_B));
  assert.ok(bob);
  assert.equal(bob.state, 'away');
  assert.equal(bob.note, null);
  assert.equal(bob.source, 'schedule');
  assert.equal(rows.find((r) => r.user_id === Number(userC)), undefined, 'non-absence timeless type is ignored');

  // Active self-set status overrides derived away.
  db.prepare(`
    INSERT INTO user_availability (user_id, state, note, expires_at, updated_at)
    VALUES (?, 'busy', 'Checking email', '2026-01-15T16:00:00Z', '2026-01-15T15:00:00Z')
  `).run(USER_A);
  const overridden = familyStatusesOverviewSlice(
    db, { userId: null, wall: false }, { today, zone: 'America/New_York', now }, { includeScheduleAbsences: true },
  ).familyStatuses;
  const aliceOverride = overridden.filter((r) => r.user_id === Number(USER_A));
  assert.equal(aliceOverride.length, 1);
  assert.equal(aliceOverride[0].state, 'busy');
  assert.equal(aliceOverride[0].note, 'Checking email');
  assert.equal(aliceOverride[0].source, undefined);

  // Once the self-set status expires, derived away returns automatically.
  const afterExpiry = familyStatusesOverviewSlice(
    db, { userId: null, wall: false }, { today, zone: 'America/New_York', now: new Date('2026-01-15T16:00:01Z') }, { includeScheduleAbsences: true },
  ).familyStatuses;
  const aliceBack = afterExpiry.filter((r) => r.user_id === Number(USER_A));
  assert.equal(aliceBack.length, 1);
  assert.equal(aliceBack[0].state, 'away');
  assert.equal(aliceBack[0].source, 'schedule');

  // Free-day override over a vacation pattern produces no away status.
  db.prepare('DELETE FROM user_availability WHERE user_id = ?').run(USER_A);
  db.prepare('DELETE FROM schedule_extra_shifts WHERE user_id = ?').run(USER_A);
  db.prepare('DELETE FROM schedule_overrides WHERE user_id = ?').run(USER_A);
  const patId = db.prepare(`
    INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length, is_active)
    VALUES (?, 'Vacation block', '2026-01-15', 1, 1)
  `).run(USER_A).lastInsertRowid;
  db.prepare('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 0, ?)').run(patId, vacationId);
  db.prepare('INSERT INTO schedule_overrides (user_id, date_key, shift_type_id) VALUES (?, ?, NULL)').run(USER_A, today);
  const clearedByOverride = familyStatusesOverviewSlice(
    db, { userId: null, wall: false }, { today, zone: 'America/New_York', now }, { includeScheduleAbsences: true },
  ).familyStatuses;
  assert.equal(clearedByOverride.find((r) => r.user_id === Number(USER_A)), undefined, 'free override cancels vacation absence');

  // Cleanup.
  db.prepare('DELETE FROM schedule_overrides').run();
  db.prepare('DELETE FROM schedule_pattern_days').run();
  db.prepare('DELETE FROM schedule_patterns').run();
  db.prepare('DELETE FROM schedule_extra_shifts').run();
  db.prepare('DELETE FROM schedule_shift_types').run();
  db.prepare('DELETE FROM users WHERE id = ?').run(userC);
});
