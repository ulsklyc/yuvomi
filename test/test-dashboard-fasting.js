import test from 'node:test';
import assert from 'node:assert/strict';
import { markupOf } from './lit-markup.js';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import Database from 'better-sqlite3-multiple-ciphers';
import { WIDGET_IDS, DEFAULT_HIDDEN_WIDGETS, defaultWidgetSize } from '../public/utils/dashboard-widgets.js';
import { PERMISSION_WIDGETS } from '../server/authorize/index.ts';
import { register } from 'node:module';
import { elementOf, parseHtml, select, sheet as cssSheet, stylesheet } from './css-cascade.js';

register('./test-browser-loader.mjs', import.meta.url);

test('fasting dashboard widget is registered and sized as a compact timer', () => {
  assert.ok(WIDGET_IDS.includes('fasting'));
  assert.ok(DEFAULT_HIDDEN_WIDGETS.has('fasting'), 'existing dashboards must opt in to the new widget');
  assert.equal(defaultWidgetSize('fasting'), '2x1');
  assert.deepEqual(PERMISSION_WIDGETS.find((item) => item.id === 'fasting'), { id: 'fasting', module: 'health' });
});

// Die geteilten Fasten-Bedienelemente (Uhr, Umschalter) erscheinen auch in einem
// Dialog der Uebersicht, ohne dass health.css geladen ist: die Uebersicht muss sie
// selbst mitbringen. Gemessen wird, was der Browser beim Laden von dashboard.css
// bekommt (die @import am Kopf samt Inhalt, test/css-cascade.js), und welchen Ton
// die gezeichnete Kachel aufgeloest traegt.
const { __test: { renderFastingWidget } } = await import('../public/pages/dashboard/index.ts');

test('dashboard owns the shared fasting control styles', () => {
  const sheet = cssSheet('dashboard.css');
  assert.ok(sheet.imports.includes('fasting-controls.css'), 'a page that loads dashboard.css gets the shared fasting control rules');
  const [tile] = select(parseHtml(markupOf(renderFastingWidget(/** @type {any} */ ({ settings: { clock_mode: 'auto', zone_mode: 'timer' }, active: null, lastCompleted: null }), '2x1'))), '.widget');
  assert.ok(tile, 'the fasting tile is drawn');
  const accent = sheet.value(tile, '--widget-accent');
  assert.equal(accent, sheet.resolve('var(--module-health)'), 'the fasting tile carries the Health tone');
  assert.notEqual(accent, sheet.resolve('var(--module-dashboard)'), 'reach: the Health tone is not the overview default');
});

// Die Kaskade selbst liest Kurz- und Langform wie der Browser: zerlegt wird beim
// Deklarieren, also schlaegt eine spaetere Kurzform eine fruehere Langform (die
// fruehere lokale Erweiterung der Klarheits-Suite nahm die Langform).
test('the cascade expands shorthands at declaration time, like the browser', () => {
  const css = stylesheet('fixture.css', '.a { border-style: dashed; outline-style: dashed } .a { border: none; outline: 0 } .b { border: 1px solid red } .b { border-top-color: blue }');
  const [a, b] = ['a', 'b'].map((name) => elementOf(`<i class="${name}"></i>`, `.${name}`));
  assert.deepEqual([css.value(a, 'border-style'), css.value(a, 'outline-style')], ['none', 'none'], 'the later shorthand wins over the earlier longhand');
  assert.deepEqual([css.value(b, 'border-top-color'), css.value(b, 'border-bottom-color')], ['blue', 'red'], 'a later longhand wins only for its own side');
});

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = 'dashboard-fasting-test-secret';

const { MIGRATIONS, get, _setTestDatabase } = await import('../server/db.js');
const { resolvePermissions, buildSessionModuleAccess } = await import('../server/authorize/index.ts');
const { createCalendarApp } = await import('./calendar-app.js');

function buildMigratedDatabase(migrations) {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  database.exec(`
    CREATE TABLE schema_migrations (
      version INTEGER PRIMARY KEY,
      description TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    )
  `);
  for (const migration of migrations) {
    if (typeof migration.up === 'function') migration.up(database);
    else database.exec(migration.up);
    if (typeof migration.afterUp === 'function') migration.afterUp(database);
    database.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)')
      .run(migration.version, migration.description);
  }
  return database;
}

const moduleDatabase = get();
const database = buildMigratedDatabase(MIGRATIONS);
_setTestDatabase(database);
moduleDatabase.close();

function seedUser(prefix) {
  return database.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role, family_role)
    VALUES (?, ?, 'hash', '#7C3AED', 'member', 'parent')
  `).run(`${prefix}-${randomUUID()}`, prefix).lastInsertRowid;
}

function setPermission(userId, resourceType, resourceKey, access) {
  database.prepare(`
    INSERT OR REPLACE INTO access_permissions
      (subject_type, subject_id, resource_type, resource_key, access)
    VALUES ('user', ?, ?, ?, ?)
  `).run(String(userId), resourceType, resourceKey, access);
}

const OWNER = seedUser('fasting-dashboard-owner');
const OTHER = seedUser('fasting-dashboard-other');
setPermission(OWNER, 'capability', 'health_use_fasting', 'allow');
setPermission(OTHER, 'capability', 'health_use_fasting', 'allow');

const ownerCompleted = database.prepare(`
  INSERT INTO health_fasts
    (user_id, start_at, end_at, start_tzid, goal_minutes, visibility, created_by, updated_by)
  VALUES (?, '2026-09-15T16:00:00.000Z', '2026-09-16T08:00:00.000Z', 'UTC', 960, 'private', ?, ?)
`).run(OWNER, OWNER, OWNER).lastInsertRowid;
database.prepare(`
  INSERT INTO health_fasts
    (user_id, start_at, end_at, start_tzid, goal_minutes, visibility, created_by, updated_by)
  VALUES (?, '2026-09-17T18:00:00.000Z', NULL, 'UTC', 960, 'family', ?, ?)
`).run(OTHER, OTHER, OTHER);
database.prepare(`
  INSERT INTO health_fasting_settings
    (user_id, default_goal_minutes, zone_mode, safety_acknowledged_at, safety_acknowledged_by)
  VALUES (?, 960, 'timer', '2026-09-01T00:00:00.000Z', ?)
`).run(OWNER, OWNER);
database.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES (?, 'remaining')")
  .run(`fasting_clock_mode:user:${OWNER}`);
database.prepare(`
  INSERT INTO medications (user_id, name, active, visibility)
  VALUES (?, 'Owner medication', 1, 'private')
`).run(OWNER);

let actor = OWNER;
let tokenScopes = null;
// createCalendarApp (test/calendar-app.js): echter Praefix, defaultEmptyBody und
// der zentrale Fehlerhandler, wie validateRequest() sie braucht (#2810).
const app = await createCalendarApp({
  mount: ['dashboard'],
  auth: (req, _res, next) => {
    const user = database.prepare('SELECT id, role, family_role FROM users WHERE id = ?').get(actor);
    req.authUserId = user.id;
    req.authRole = user.role;
    req.session = { userId: user.id, role: user.role };
    req.sessionModuleAccess = buildSessionModuleAccess(resolvePermissions(database, user));
    req.authScopes = tokenScopes;
    next();
  },
});
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const endpoint = `http://127.0.0.1:${server.address().port}/api/v1/dashboard/`;

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  database.close();
});

async function dashboard() {
  const response = await fetch(endpoint);
  assert.equal(response.status, 200);
  return response.json();
}

test('dashboard fasting payload is self-only even when another fast is family-visible and active', async () => {
  const body = await dashboard();
  assert.equal(body.fasting.active, null, 'another member active fast must never enter this personal widget');
  assert.deepEqual(body.fasting, {
    settings: { clock_mode: 'remaining', zone_mode: 'timer' },
    active: null,
    lastCompleted: { end_at: '2026-09-16T08:00:00.000Z' },
  }, 'the cached dashboard payload contains only widget fields');
});

test('dashboard fasting payload exposes only fields needed by the widget clock', async () => {
  const fastId = database.prepare(`
    INSERT INTO health_fasts
      (user_id, start_at, start_tzid, goal_minutes, rating, note, visibility, created_by, updated_by)
    VALUES (?, '2026-09-20T08:00:00.000Z', 'UTC', 960, 5, 'Widget must not receive this.', 'private', ?, ?)
  `).run(OWNER, OWNER, OWNER).lastInsertRowid;

  try {
    const body = await dashboard();
    assert.deepEqual(body.fasting.active, {
      id: Number(fastId),
      revision: 1,
      start_at: '2026-09-20T08:00:00.000Z',
      goal_minutes: 960,
    });
  } finally {
    database.prepare('DELETE FROM health_fasts WHERE id = ?').run(fastId);
  }
});

test('a medication aggregation failure does not erase valid fasting state', async () => {
  database.exec('ALTER TABLE medication_schedules RENAME TO medication_schedules_unavailable');
  try {
    const body = await dashboard();
    assert.equal(body.health.hasMeds, false, 'the medication slice uses its empty failure payload');
    assert.equal(body.fasting.lastCompleted?.end_at, '2026-09-16T08:00:00.000Z',
      'the independently loaded fasting widget remains available');
  } finally {
    database.exec('ALTER TABLE medication_schedules_unavailable RENAME TO medication_schedules');
  }
});

test('dashboard keeps Health data visible when the fasting query fails', async () => {
  database.exec('ALTER TABLE health_fasts RENAME TO health_fasts_unavailable');
  try {
    const body = await dashboard();
    assert.equal(body.fasting, null, 'the widget retains its retryable error state');
    assert.equal(body.health.hasMeds, true, 'fasting failure must not erase other Health data');
  } finally {
    database.exec('ALTER TABLE health_fasts_unavailable RENAME TO health_fasts');
  }
});

test('dashboard fasting payload keeps the empty widget shape when the capability is denied', async () => {
  setPermission(OWNER, 'capability', 'health_use_fasting', 'none');
  try {
    const body = await dashboard();
    assert.deepEqual(body.fasting, {
      settings: { clock_mode: 'auto', zone_mode: 'timer' }, active: null, lastCompleted: null,
    }, 'capability denial keeps the documented empty payload shape');
    assert.equal(body.health.hasMeds, true, 'a fasting capability denial must not erase other Health data');
  } finally {
    setPermission(OWNER, 'capability', 'health_use_fasting', 'allow');
  }
});

test('dashboard fasting payload follows Health module and API-token scope denial', async () => {
  setPermission(OWNER, 'module', 'health', 'none');
  try {
    assert.deepEqual((await dashboard()).fasting, {
      settings: { clock_mode: 'auto', zone_mode: 'timer' }, active: null, lastCompleted: null,
    }, 'Health none must use the denied payload');
  } finally {
    database.prepare(`
      DELETE FROM access_permissions
      WHERE subject_type = 'user' AND subject_id = ? AND resource_type = 'module' AND resource_key = 'health'
    `).run(String(OWNER));
  }

  tokenScopes = ['dashboard:read'];
  try {
    const body = await dashboard();
    assert.deepEqual(body.fasting, {
      settings: { clock_mode: 'auto', zone_mode: 'timer' }, active: null, lastCompleted: null,
    }, 'a token without health scope must use the denied payload');
    assert.equal(body.health.hasMeds, false, 'the Health denied payload must cover the entire Health slice');
  } finally {
    tokenScopes = null;
  }
});
