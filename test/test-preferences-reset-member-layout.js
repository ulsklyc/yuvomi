/**
 * Test: Admins reset a member's overview and menu layout (#1560)
 * Purpose: Exercises POST /api/v1/preferences/users/:id/reset-layout against
 *          the real server (session, CSRF, SQLite, permissions):
 *            - admin succeeds and clears personal overview (desktop, glance, phone)
 *              so the member follows household defaults including later changes;
 *            - module_order, mobile_nav_order, and hidden_modules reset to standard;
 *            - legacy pre-16.08 household module_order in sync_config is NOT
 *              resurrected because module_order:user:<id> is written as '[]'
 *              while leaving the legacy household key intact for other members;
 *            - non-admin receives 403 admin_required and target state is untouched;
 *            - unauthenticated receives 401;
 *            - unknown user, 0, negative id, and display account receive 404;
 *            - malformed user id receives 400 validation error;
 *            - denied modules in member_permissions remain denied;
 *            - unrelated personal settings and other members stay untouched;
 *            - admin can reset their own layout and an active staff account.
 * Run: npm run test:preferences-reset-member-layout
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { startTestServer, cookieHeader } from './server-ready.js';

const { baseUrl: BASE } = await startTestServer({
  name: 'preferences-reset-member-layout',
  env: {
    SESSION_SECRET: 'test-reset-member-layout-secret-32chars',
    DB_PATH: ':memory:',
    TZ: 'UTC',
  },
});

const db = (await import('../server/db.js')).get();
const { hashPassword } = await import('../server/utils/password.js');
const { writeSubjectPermissions } = await import('../server/authorize/index.ts');

let ipCounter = 0;
/**
 * @param {string} method
 * @param {string} path
 * @param {{ headers?: Record<string, string>, body?: unknown }} [options]
 */
async function http(method, path, { headers = {}, body } = {}) {
  ipCounter += 1;
  const xff = `10.42.${Math.floor(ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'X-Forwarded-For': xff,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: res.status, body: parsed, headers: res.headers };
}

/** @param {string} username @param {string} password */
async function login(username, password) {
  const res = await http('POST', '/api/v1/auth/login', { body: { username, password } });
  assert.equal(res.status, 200, `login ${username}: ${JSON.stringify(res.body)}`);
  return { Cookie: cookieHeader(res.headers.get('set-cookie')), 'X-CSRF-Token': res.body.csrfToken };
}

/** @param {string} key */
function rawConfig(key) {
  return db.prepare('SELECT value FROM sync_config WHERE key = ?').get(key)?.value ?? null;
}

/** @param {string} key @param {string} value */
function setConfig(key, value) {
  db.prepare(`
    INSERT INTO sync_config (key, value)
    VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, value);
}

const setup = await http('POST', '/api/v1/auth/setup', {
  body: { username: 'admin', display_name: 'Admin', password: 'admin-password-123' },
});
assert.equal(setup.status, 201, `setup: ${JSON.stringify(setup.body)}`);
const adminId = db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id;
const adminHeaders = await login('admin', 'admin-password-123');

const memberHash = await hashPassword('member-password-123');
const memberId = Number(db.prepare(`
  INSERT INTO users (username, display_name, password_hash, role, family_role)
  VALUES ('alice', 'Alice', ?, 'member', 'parent') RETURNING id
`).get(memberHash).id);
const memberHeaders = await login('alice', 'member-password-123');

const otherId = Number(db.prepare(`
  INSERT INTO users (username, display_name, password_hash, role, family_role)
  VALUES ('bob', 'Bob', ?, 'member', 'parent') RETURNING id
`).get(memberHash).id);
const otherHeaders = await login('bob', 'member-password-123');

const staffId = Number(db.prepare(`
  INSERT INTO users (username, display_name, password_hash, role, family_role)
  VALUES ('helper', 'Helper', ?, 'member', 'other') RETURNING id
`).get(memberHash).id);
db.prepare('INSERT INTO housekeeping_workers (user_id) VALUES (?)').run(staffId);

const displayId = Number(db.prepare(`
  INSERT INTO users (username, display_name, password_hash, role, family_role)
  VALUES ('walldisplay', 'Kitchen Wall', 'x', 'member', 'other') RETURNING id
`).get().id);
db.prepare(`
  INSERT INTO display_accounts (user_id, created_by)
  VALUES (?, ?)
`).run(displayId, adminId);

const DEFAULT_WIDGETS_V1 = [{ id: 'calendar', visible: true, order: 0, size: '2x2' }];
const DEFAULT_WIDGETS_V2 = [{ id: 'shopping', visible: true, order: 0, size: '2x1' }];
const CUSTOM_WIDGETS = [{ id: 'tasks', visible: true, order: 0, size: '4x2' }];
const CUSTOM_PHONE_WIDGETS = [{ id: 'notes', visible: true, order: 0 }];

test('rejects unauthenticated requests with 401', async () => {
  const res = await http('POST', `/api/v1/preferences/users/${memberId}/reset-layout`);
  assert.equal(res.status, 401);
});

test('rejects non-admin requests with 403 admin_required and leaves layout untouched', async () => {
  setConfig(`dashboard_widgets:user:${otherId}`, JSON.stringify(CUSTOM_WIDGETS));
  setConfig(`module_order:user:${otherId}`, JSON.stringify(['notes', 'tasks']));
  setConfig(`mobile_nav_order:user:${otherId}`, JSON.stringify(['notes', 'tasks']));
  setConfig(`hidden_modules:user:${otherId}`, JSON.stringify(['waste']));

  const res = await http('POST', `/api/v1/preferences/users/${otherId}/reset-layout`, { headers: memberHeaders });
  assert.equal(res.status, 403);
  assert.equal(res.body.reason, 'admin_required');

  assert.equal(rawConfig(`dashboard_widgets:user:${otherId}`), JSON.stringify(CUSTOM_WIDGETS));
  assert.equal(rawConfig(`module_order:user:${otherId}`), JSON.stringify(['notes', 'tasks']));
  assert.equal(rawConfig(`mobile_nav_order:user:${otherId}`), JSON.stringify(['notes', 'tasks']));
  assert.equal(rawConfig(`hidden_modules:user:${otherId}`), JSON.stringify(['waste']));
});

test('rejects unknown, zero, negative, and display account IDs with 404 and malformed ID with 400', async () => {
  for (const id of [999999, 0, -1, displayId]) {
    const res = await http('POST', `/api/v1/preferences/users/${id}/reset-layout`, { headers: adminHeaders });
    assert.equal(res.status, 404, `id=${id}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.reason, 'members_member_not_found');
  }
  const bad = await http('POST', '/api/v1/preferences/users/abc/reset-layout', { headers: adminHeaders });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.reason, 'validation');
});

test('resets overview to household default (including later changes) and phone layout to follow desktop', async () => {
  const pub1 = await http('PUT', '/api/v1/preferences', {
    headers: adminHeaders,
    body: { dashboard_widgets_default: DEFAULT_WIDGETS_V1, dashboard_today_glance_default: false },
  });
  assert.equal(pub1.status, 200);

  const memberPut = await http('PUT', '/api/v1/preferences', {
    headers: memberHeaders,
    body: {
      dashboard_widgets: CUSTOM_WIDGETS,
      dashboard_today_glance: true,
      dashboard_widgets_phone: CUSTOM_PHONE_WIDGETS,
      module_order: ['notes', 'tasks'],
      mobile_nav_order: ['notes', 'budget'],
      hidden_modules: ['waste', 'inventory'],
      module_colors: { tasks: { light: '#112233' } },
      calendar_default_reminders: [60],
    },
  });
  assert.equal(memberPut.status, 200);

  const before = await http('GET', '/api/v1/preferences', { headers: memberHeaders });
  assert.equal(before.body.data.dashboard_follows_default, false);
  assert.equal(before.body.data.dashboard_follows_phone_default, false);

  const reset = await http('POST', `/api/v1/preferences/users/${memberId}/reset-layout`, { headers: adminHeaders });
  assert.equal(reset.status, 200, JSON.stringify(reset.body));
  assert.deepEqual(reset.body.data, {
    user_id: memberId,
    dashboard_follows_default: true,
    dashboard_follows_phone_default: true,
    module_order: [],
    mobile_nav_order: [],
    hidden_modules: [],
  });

  assert.equal(rawConfig(`dashboard_widgets:user:${memberId}`), null);
  assert.equal(rawConfig(`dashboard_today_glance:user:${memberId}`), null);
  assert.equal(rawConfig(`dashboard_widgets_phone:user:${memberId}`), null);
  assert.equal(rawConfig(`mobile_nav_order:user:${memberId}`), null);
  assert.equal(rawConfig(`hidden_modules:user:${memberId}`), null);

  const afterV1 = await http('GET', '/api/v1/preferences', { headers: memberHeaders });
  assert.equal(afterV1.body.data.dashboard_follows_default, true);
  assert.equal(afterV1.body.data.dashboard_follows_phone_default, true);
  assert.deepEqual(afterV1.body.data.dashboard_widgets, DEFAULT_WIDGETS_V1);
  assert.equal(afterV1.body.data.dashboard_today_glance, false);
  assert.equal(afterV1.body.data.dashboard_widgets_phone, null);
  assert.deepEqual(afterV1.body.data.module_order, []);
  assert.deepEqual(afterV1.body.data.mobile_nav_order, []);
  assert.deepEqual(afterV1.body.data.hidden_modules, []);

  assert.deepEqual(afterV1.body.data.module_colors, { tasks: { light: '#112233' } });
  assert.deepEqual(afterV1.body.data.calendar_default_reminders, [60]);

  const pub2 = await http('PUT', '/api/v1/preferences', {
    headers: adminHeaders,
    body: { dashboard_widgets_default: DEFAULT_WIDGETS_V2, dashboard_today_glance_default: true },
  });
  assert.equal(pub2.status, 200);

  const afterV2 = await http('GET', '/api/v1/preferences', { headers: memberHeaders });
  assert.deepEqual(afterV2.body.data.dashboard_widgets, DEFAULT_WIDGETS_V2);
  assert.equal(afterV2.body.data.dashboard_today_glance, true);
  assert.equal(afterV2.body.data.dashboard_follows_default, true);
});

test('does not resurrect legacy pre-16.08 household module_order and leaves other members untouched', async () => {
  setConfig('module_order', JSON.stringify(['budget', 'notes', 'tasks']));
  setConfig(`module_order:user:${memberId}`, JSON.stringify(['notes', 'budget']));
  setConfig(`module_order:user:${otherId}`, JSON.stringify(['health', 'tasks']));
  setConfig(`mobile_nav_order:user:${otherId}`, JSON.stringify(['notes', 'budget']));
  setConfig(`hidden_modules:user:${otherId}`, JSON.stringify(['waste']));

  const reset = await http('POST', `/api/v1/preferences/users/${memberId}/reset-layout`, { headers: adminHeaders });
  assert.equal(reset.status, 200);
  assert.deepEqual(reset.body.data.module_order, []);

  assert.equal(rawConfig(`module_order:user:${memberId}`), '[]');
  assert.equal(rawConfig('module_order'), JSON.stringify(['budget', 'notes', 'tasks']));

  const memberPrefs = await http('GET', '/api/v1/preferences', { headers: memberHeaders });
  assert.deepEqual(memberPrefs.body.data.module_order, []);

  const otherPrefs = await http('GET', '/api/v1/preferences', { headers: otherHeaders });
  assert.deepEqual(otherPrefs.body.data.module_order, ['health', 'tasks']);
  assert.deepEqual(otherPrefs.body.data.mobile_nav_order, ['notes', 'budget']);
  assert.deepEqual(otherPrefs.body.data.hidden_modules, ['waste']);
});

test('never expands module permissions when resetting hidden_modules', async () => {
  writeSubjectPermissions(db, 'user', memberId, { modules: { budget: 'none' } });
  setConfig(`hidden_modules:user:${memberId}`, JSON.stringify(['budget', 'waste']));

  const reset = await http('POST', `/api/v1/preferences/users/${memberId}/reset-layout`, { headers: adminHeaders });
  assert.equal(reset.status, 200);
  assert.deepEqual(reset.body.data.hidden_modules, []);

  const budgetRes = await http('GET', '/api/v1/budget', { headers: memberHeaders });
  assert.equal(budgetRes.status, 403);
});

test('admin can reset their own layout and an active housekeeping staff account', async () => {
  setConfig(`module_order:user:${adminId}`, JSON.stringify(['notes', 'tasks']));
  setConfig(`hidden_modules:user:${adminId}`, JSON.stringify(['waste']));
  const selfReset = await http('POST', `/api/v1/preferences/users/${adminId}/reset-layout`, { headers: adminHeaders });
  assert.equal(selfReset.status, 200);
  assert.equal(selfReset.body.data.user_id, adminId);
  assert.equal(rawConfig(`module_order:user:${adminId}`), '[]');
  assert.equal(rawConfig(`hidden_modules:user:${adminId}`), null);

  setConfig(`module_order:user:${staffId}`, JSON.stringify(['notes']));
  const staffReset = await http('POST', `/api/v1/preferences/users/${staffId}/reset-layout`, { headers: adminHeaders });
  assert.equal(staffReset.status, 200);
  assert.equal(staffReset.body.data.user_id, staffId);
  assert.equal(rawConfig(`module_order:user:${staffId}`), '[]');
});
