/**
 * Dashboard Health tile - cared-for household members' open doses (#1951).
 *
 * Exercises the real GET /api/v1/dashboard router over a migrated in-memory
 * SQLite database with a frozen clock in Europe/Berlin.
 *
 * Run: node --test test/test-dashboard-health-caregivers.js
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import test, { mock } from 'node:test';
import { createCalendarApp } from './calendar-app.js';

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = 'dashboard-health-caregivers-test-secret';

const { default: Database } = await import(/** @type {any} */ ('better-sqlite3-multiple-ciphers'));
const { MIGRATIONS, get, _setTestDatabase } = await import('../server/db.js');
const { resolvePermissions, buildSessionModuleAccess } = await import('../server/authorize/index.ts');

const FROZEN_NOW = new Date('2026-10-05T10:00:00.000Z'); // Monday 12:00 in Europe/Berlin
const TODAY = '2026-10-05';
const MONDAY_MASK = 1 << 0;
const TUESDAY_MASK = 1 << 1;

const moduleDatabase = get();
const db = new Database(':memory:');
db.pragma('foreign_keys = ON');
db.exec(`
  CREATE TABLE schema_migrations (
    version INTEGER PRIMARY KEY,
    description TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
  )
`);
for (const migration of MIGRATIONS) {
  if (typeof migration.up === 'function') migration.up(db);
  else db.exec(migration.up);
  if (typeof migration.afterUp === 'function') migration.afterUp(db);
  db.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)')
    .run(migration.version, migration.description);
}
_setTestDatabase(db);
moduleDatabase.close();

db.prepare(`
  INSERT INTO sync_config (key, value) VALUES ('household_timezone', 'Europe/Berlin')
  ON CONFLICT(key) DO UPDATE SET value = excluded.value
`).run();
db.prepare(`
  INSERT INTO sync_config (key, value) VALUES ('disabled_modules', '[]')
  ON CONFLICT(key) DO UPDATE SET value = excluded.value
`).run();

/** @param {string} displayName */
function seedUser(displayName, role = 'member', familyRole = 'parent') {
  return Number(db.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role, family_role)
    VALUES (?, ?, 'hash', '#007AFF', ?, ?)
  `).run(`${displayName.toLowerCase().replace(/[^a-z0-9]/g, '')}-${randomUUID()}`, displayName, role, familyRole).lastInsertRowid);
}

/**
 * @param {number} userId
 * @param {string} name
 * @param {{ active?: number, visibility?: string, stockQty?: number | null, refillThreshold?: number | null }} [opts]
 */
function addMed(userId, name, { active = 1, visibility = 'private', stockQty = null, refillThreshold = null } = {}) {
  return Number(db.prepare(`
    INSERT INTO medications (user_id, name, active, visibility, stock_qty, refill_threshold)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(userId, name, active, visibility, stockQty, refillThreshold).lastInsertRowid);
}

/**
 * @param {number} medId
 * @param {string} timeOfDay
 * @param {{ active?: number, daysMask?: number | null, startDate?: string | null, endDate?: string | null }} [opts]
 */
function addSchedule(medId, timeOfDay, { active = 1, daysMask = null, startDate = null, endDate = null } = {}) {
  return Number(db.prepare(`
    INSERT INTO medication_schedules (medication_id, time_of_day, days_mask, start_date, end_date, active)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(medId, timeOfDay, daysMask, startDate, endDate, active).lastInsertRowid);
}

/**
 * @param {number} medId
 * @param {number} scheduleId
 * @param {string} timeOfDay
 * @param {string} status
 */
function addLog(medId, scheduleId, timeOfDay, status) {
  db.prepare(`
    INSERT INTO medication_logs (medication_id, schedule_id, scheduled_at, status)
    VALUES (?, ?, ?, ?)
  `).run(medId, scheduleId, `${TODAY}T${timeOfDay}`, status);
}

/**
 * @param {number} subjectId
 * @param {number} caregiverId
 */
function grantCare(subjectId, caregiverId) {
  db.prepare('INSERT OR IGNORE INTO health_care_grants (subject_id, caregiver_id) VALUES (?, ?)').run(subjectId, caregiverId);
}

/**
 * @param {number} subjectId
 * @param {number} caregiverId
 */
function revokeCare(subjectId, caregiverId) {
  db.prepare('DELETE FROM health_care_grants WHERE subject_id = ? AND caregiver_id = ?').run(subjectId, caregiverId);
}

/** @param {number} userId */
function denyHealth(userId) {
  db.prepare(`
    INSERT OR REPLACE INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
    VALUES ('user', ?, 'module', 'health', 'none')
  `).run(String(userId));
}

/** @param {number} userId */
function clearPermissions(userId) {
  db.prepare("DELETE FROM access_permissions WHERE subject_type = 'user' AND subject_id = ?").run(String(userId));
}

const ADMIN = seedUser('Admin', 'admin', 'parent');
const PARENT = seedUser('Parent', 'member', 'parent');
const NO_OWN_MEDS_PARENT = seedUser('Carer', 'member', 'parent');
const CHILD_OPEN = seedUser('Mia', 'member', 'child');
const CHILD_DONE = seedUser('Leo', 'member', 'child');
const STRANGER = seedUser('Sam', 'member', 'parent');
const DEACTIVATED = seedUser('Former', 'member', 'child');
db.prepare("UPDATE users SET deactivated_at = '2026-09-01T00:00:00Z' WHERE id = ?").run(DEACTIVATED);
const DISPLAY = seedUser('KitchenWall', 'member', 'parent');
db.prepare('INSERT INTO display_accounts (user_id) VALUES (?)').run(DISPLAY);

// Parent's own medications: 2 doses today (1 taken, 1 open), stock OK.
const parentMed = addMed(PARENT, 'ParentVitD', { visibility: 'private', stockQty: 20, refillThreshold: 5 });
const parentMorning = addSchedule(parentMed, '08:00', { daysMask: MONDAY_MASK });
addSchedule(parentMed, '20:00', { daysMask: MONDAY_MASK });
addLog(parentMed, parentMorning, '08:00', 'taken');

// Child Mia (cared for): 1 private med with 2 open doses today + low stock (must NOT leak to parent's lowStockCount).
// Plus 1 inactive med, 1 wrong weekday, 1 ended window, 1 taken dose, 1 skipped dose.
const miaPrivateMed = addMed(CHILD_OPEN, 'MiaAntibiotic', { visibility: 'private', stockQty: 1, refillThreshold: 5 });
const miaTaken = addSchedule(miaPrivateMed, '07:00', { daysMask: MONDAY_MASK });
const miaSkipped = addSchedule(miaPrivateMed, '07:30', { daysMask: MONDAY_MASK });
addSchedule(miaPrivateMed, '14:00', { daysMask: MONDAY_MASK });
addSchedule(miaPrivateMed, '09:00', { daysMask: MONDAY_MASK });
addSchedule(miaPrivateMed, '10:00', { daysMask: TUESDAY_MASK });
addSchedule(miaPrivateMed, '11:00', { daysMask: MONDAY_MASK, endDate: '2026-10-04' });
addSchedule(miaPrivateMed, '12:00', { daysMask: MONDAY_MASK, startDate: '2026-10-06' });
addSchedule(miaPrivateMed, '13:00', { daysMask: MONDAY_MASK, active: 0 });
addLog(miaPrivateMed, miaTaken, '07:00', 'taken');
addLog(miaPrivateMed, miaSkipped, '07:30', 'skipped');

const miaInactiveMed = addMed(CHILD_OPEN, 'MiaOldMed', { active: 0, visibility: 'private' });
addSchedule(miaInactiveMed, '06:00', { daysMask: MONDAY_MASK });

// Child Leo (cared for): all doses taken/skipped -> must be omitted from caredFor.
const leoMed = addMed(CHILD_DONE, 'LeoAllergy', { visibility: 'private' });
const leoMorning = addSchedule(leoMed, '08:00', { daysMask: MONDAY_MASK });
const leoEvening = addSchedule(leoMed, '18:00', { daysMask: MONDAY_MASK });
addLog(leoMed, leoMorning, '08:00', 'taken');
addLog(leoMed, leoEvening, '18:00', 'skipped');

// Stranger (NOT cared for): family-visible med -> MUST stay out (#592).
const strangerMed = addMed(STRANGER, 'StrangerFamilyMed', { visibility: 'family' });
addSchedule(strangerMed, '08:30', { daysMask: MONDAY_MASK });

// Deactivated user with a care grant -> MUST stay out (not a household member).
const formerMed = addMed(DEACTIVATED, 'FormerMed', { visibility: 'private' });
addSchedule(formerMed, '08:00', { daysMask: MONDAY_MASK });

// Care grants
grantCare(CHILD_OPEN, PARENT);
grantCare(CHILD_DONE, PARENT);
grantCare(DEACTIVATED, PARENT);
grantCare(CHILD_OPEN, NO_OWN_MEDS_PARENT);

let actor = PARENT;
let authMethod = 'session';
const app = await createCalendarApp({
  mount: ['dashboard'],
  auth: (req, _res, next) => {
    const user = db.prepare('SELECT id, role, family_role FROM users WHERE id = ?').get(actor);
    req.authUserId = user.id;
    req.authRole = user.role;
    req.authMethod = authMethod;
    req.session = { userId: user.id, role: user.role };
    req.sessionModuleAccess = user.role === 'admin'
      ? null
      : buildSessionModuleAccess(resolvePermissions(db, user));
    req.authScopes = null;
    next();
  },
});
const server = http.createServer(app);
await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
const base = `http://127.0.0.1:${addr.port}/api/v1/dashboard`;

test.after(() => { server.close(); db.close(); });

/** @param {number} userId */
async function dashboardAs(userId, query = '', method = 'session') {
  actor = userId;
  authMethod = method;
  const res = await fetch(`${base}${query}`);
  assert.equal(res.status, 200);
  return res.json();
}

test('active care grant shows cared-for private open doses separately from own counts', async () => {
  mock.timers.enable({ apis: ['Date'], now: FROZEN_NOW });
  try {
    const body = await dashboardAs(PARENT);
    assert.equal(body.health.hasMeds, true);
    assert.equal(body.health.dosesTotal, 2);
    assert.equal(body.health.dosesTaken, 1);
    assert.equal(body.health.dosesSkipped, 0);
    assert.deepEqual(body.health.nextDose, { name: 'ParentVitD', time: '20:00' });
    assert.equal(body.health.lowStockCount, 0, 'cared-for low stock must not leak into own lowStockCount');

    assert.deepEqual(body.health.caredFor, [
      {
        userId: CHILD_OPEN,
        displayName: 'Mia',
        openCount: 2,
        nextDose: { name: 'MiaAntibiotic', time: '09:00' },
      },
    ]);
    assert.ok(!JSON.stringify(body).includes('MiaOldMed'));
    assert.ok(!JSON.stringify(body).includes('LeoAllergy'));
    assert.ok(!JSON.stringify(body).includes('StrangerFamilyMed'));
    assert.ok(!JSON.stringify(body).includes('FormerMed'));
  } finally {
    mock.timers.reset();
  }
});

test('caregiver with no own medications still receives caredFor entries', async () => {
  mock.timers.enable({ apis: ['Date'], now: FROZEN_NOW });
  try {
    const body = await dashboardAs(NO_OWN_MEDS_PARENT);
    assert.equal(body.health.hasMeds, false);
    assert.equal(body.health.dosesTotal, 0);
    assert.equal(body.health.nextDose, null);
    assert.deepEqual(body.health.caredFor, [
      {
        userId: CHILD_OPEN,
        displayName: 'Mia',
        openCount: 2,
        nextDose: { name: 'MiaAntibiotic', time: '09:00' },
      },
    ]);
  } finally {
    mock.timers.reset();
  }
});

test('revoking a care grant removes the cared-for entry on the next request', async () => {
  mock.timers.enable({ apis: ['Date'], now: FROZEN_NOW });
  try {
    const before = await dashboardAs(PARENT);
    assert.equal(before.health.caredFor.length, 1);

    revokeCare(CHILD_OPEN, PARENT);
    try {
      const after = await dashboardAs(PARENT);
      assert.deepEqual(after.health.caredFor, []);
      assert.ok(!JSON.stringify(after).includes('MiaAntibiotic'));
    } finally {
      grantCare(CHILD_OPEN, PARENT);
    }
  } finally {
    mock.timers.reset();
  }
});

test('admin without a care grant sees no cared-for entries', async () => {
  mock.timers.enable({ apis: ['Date'], now: FROZEN_NOW });
  try {
    const body = await dashboardAs(ADMIN);
    assert.deepEqual(body.health.caredFor, []);
    assert.ok(!JSON.stringify(body).includes('MiaAntibiotic'));
    assert.ok(!JSON.stringify(body).includes('StrangerFamilyMed'));
  } finally {
    mock.timers.reset();
  }
});

test('health module denied returns empty caredFor list', async () => {
  mock.timers.enable({ apis: ['Date'], now: FROZEN_NOW });
  try {
    denyHealth(PARENT);
    const body = await dashboardAs(PARENT);
    assert.deepEqual(body.health.caredFor, []);
    assert.equal(body.health.hasMeds, false);
    assert.ok(!JSON.stringify(body).includes('MiaAntibiotic'));
  } finally {
    clearPermissions(PARENT);
    mock.timers.reset();
  }
});

test('wall and household audience never receive cared-for health data', async () => {
  mock.timers.enable({ apis: ['Date'], now: FROZEN_NOW });
  try {
    const wall = await dashboardAs(PARENT, '?audience=household');
    assert.deepEqual(wall.health.caredFor, []);
    assert.ok(!JSON.stringify(wall).includes('MiaAntibiotic'));

    const display = await dashboardAs(DISPLAY, '', 'display');
    assert.deepEqual(display.health.caredFor, []);
    assert.ok(!JSON.stringify(display).includes('MiaAntibiotic'));
  } finally {
    mock.timers.reset();
  }
});
