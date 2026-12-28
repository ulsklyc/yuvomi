/**
 * Test: reactivating a deactivated account (#3782)
 * Purpose: `POST /api/v1/auth/users/:id/reactivate` clears `users.deactivated_at`
 *          and keeps `role = 'member'`. Nothing that `deactivate()` ended comes
 *          back silently, permissions hold on every caller, concurrent requests
 *          settle as one 200 and one 409, and the reactivated account keeps no
 *          visibility past the household rules.
 * Run: npm run test:user-reactivation
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { startTestServer, cookieHeader } from './server-ready.js';

const { baseUrl: BASE } = await startTestServer({
  name: 'user-reactivation',
  env: {
    SESSION_SECRET: 'test-user-reactivation-secret-32chars',
    RATE_LIMIT_MAX_ATTEMPTS: '500',
  },
});
const db = (await import('../server/db.js')).get();
const { FEED_TOKEN_COLUMNS } = await import('../server/services/user-removal.js');
const { hashRecoveryCode } = await import('../server/utils/totp.js');

/**
 * @param {string} username
 * @param {string} password
 */
async function loginRaw(username, password) {
  return fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
}

/**
 * @param {string} username
 * @param {string} password
 */
async function login(username, password) {
  const res = await loginRaw(username, password);
  assert.equal(res.status, 200, `login ${username}`);
  const cookie = cookieHeader(res.headers.get('set-cookie'));
  return { cookie, csrfToken: (await res.json()).csrfToken };
}

/**
 * @param {{ token?: string, cookie?: string, csrfToken?: string }} session
 */
function as(session) {
  /** @type {Record<string, string>} */
  const headers = session.token
    ? { 'Content-Type': 'application/json', Authorization: `Bearer ${session.token}` }
    : { 'Content-Type': 'application/json', Cookie: session.cookie ?? '', 'X-CSRF-Token': session.csrfToken ?? '' };
  /**
   * @param {string} method
   * @param {string} path
   * @param {unknown} [body]
   */
  return async (method, path, body) => {
    const res = await fetch(`${BASE}/api/v1${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let json = null;
    try { json = await res.json(); } catch { /* empty body */ }
    return { status: res.status, body: json };
  };
}

await fetch(`${BASE}/api/v1/auth/setup`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', display_name: 'Admin', password: 'adminpass123' }),
});
const adminSession = await login('admin', 'adminpass123');
const admin = as(adminSession);
const ADMIN = db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id;

let counter = 0;
/**
 * @param {string} displayName
 * @param {Record<string, unknown>} [extra]
 */
async function member(displayName, extra = {}) {
  counter += 1;
  const username = `remem${counter}`;
  const password = `${username}-pass-123`;
  const r = await admin('POST', '/auth/users', { username, display_name: displayName, password, ...extra });
  assert.equal(r.status, 201, `create ${username}`);
  return { id: r.body.user.id, username, password, name: displayName };
}

/** @param {number} id */
const row = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
/** @param {string} sql @param {...unknown} args */
const count = (sql, ...args) => db.prepare(sql).get(...args).n;

/** @param {{ id: number, name: string }} user */
function leaveTrace(user) {
  return Number(db.prepare(`
    INSERT INTO tasks(title, status, visibility, created_by) VALUES (?, 'open', 'all', ?) RETURNING id
  `).get(`Task by ${user.name}`, user.id).id);
}

/** @param {{ id: number, name: string }} user */
async function deactivate(user) {
  leaveTrace(user);
  const r = await admin('DELETE', `/auth/users/${user.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.outcome, 'deactivated');
  return r;
}

/** @param {number} userId */
function sessionsOf(userId) {
  return db.prepare('SELECT sess FROM sessions').all()
    .filter((/** @type {any} */ r) => { try { return JSON.parse(r.sess).userId === userId; } catch { return false; } }).length;
}

test('admin reactivates a former admin: deactivated_at clears, role stays member, sign-in works again', async () => {
  const u = await member('Returning Admin', { system_admin: true });
  assert.equal(row(u.id).role, 'admin');

  // Sign in and capture existing session cookie before deactivation.
  const oldSession = await login(u.username, u.password);
  const oldCall = as(oldSession);
  assert.equal((await oldCall('GET', '/auth/me')).status, 200);

  await deactivate(u);
  assert.match(row(u.id).deactivated_at, /^\d{4}-/);
  assert.equal(row(u.id).role, 'member');
  assert.equal((await loginRaw(u.username, u.password)).status, 403);

  const reactivated = await admin('POST', `/auth/users/${u.id}/reactivate`, {});
  assert.equal(reactivated.status, 200, JSON.stringify(reactivated.body));
  assert.equal(reactivated.body.user.id, u.id);
  assert.equal(reactivated.body.user.deactivated_at, null);
  assert.equal(reactivated.body.user.role, 'member');
  assert.equal(reactivated.body.user.is_household_member, true);
  assert.equal(row(u.id).deactivated_at, null);
  assert.equal(row(u.id).role, 'member');

  // Old session stays dead.
  assert.equal((await oldCall('GET', '/auth/me')).status, 401);
  assert.equal(sessionsOf(u.id), 0);

  // Person signs in again with the existing password and is a member.
  const fresh = await login(u.username, u.password);
  const me = await as(fresh)('GET', '/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.user.role, 'member');
  assert.equal((await as(fresh)('GET', '/auth/api-tokens')).status, 403);

  // Appears as active in both GET /auth/users and GET /family/members.
  const usersList = (await admin('GET', '/auth/users')).body.data;
  const listedUser = usersList.find((/** @type {any} */ x) => x.id === u.id);
  assert.equal(listedUser.deactivated_at, null);
  assert.equal(listedUser.role, 'member');
  assert.equal(listedUser.is_household_member, true);

  const membersList = (await admin('GET', '/family/members')).body.data;
  assert.ok(membersList.some((/** @type {any} */ x) => x.id === u.id), 'reactivated member is selectable again');
});

test('nothing ended during deactivation comes back silently', async () => {
  const u = await member('Ended Access');
  const other = await member('Care Subject');
  const userSession = await login(u.username, u.password);
  const userCall = as(userSession);

  // API tokens (both subject and creator).
  const createdToken = await admin('POST', '/auth/api-tokens', { name: 'sub-tok', subject_user_id: u.id });
  assert.equal(createdToken.status, 201);
  const rawToken = createdToken.body.token;
  assert.equal((await as({ token: rawToken })('GET', '/tasks')).status, 200);

  // Feed addresses, SSO binding, TOTP secret, recovery codes.
  db.prepare(`UPDATE users SET ${FEED_TOKEN_COLUMNS.map((c) => `${c} = '${c}-${u.id}'`).join(', ')}, oidc_sub = 'sub-${u.id}', oidc_provider = 'https://idp.example/' WHERE id = ?`).run(u.id);
  db.prepare("INSERT INTO user_totp (user_id, secret, confirmed_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))").run(u.id, 'JBSWY3DPEHPK3PXP');
  db.prepare('INSERT INTO user_recovery_codes (user_id, code_hash) VALUES (?, ?)').run(u.id, hashRecoveryCode('REACTIVATE12'));

  // A passkey stays with the account: it signs in again as soon as the account is active.
  db.prepare("INSERT INTO user_passkeys (user_id, credential_id, public_key, name) VALUES (?, ?, x'00', 'Phone')").run(u.id, `cred-${u.id}`);

  // Push subscription, notification channel, unsent reminder, open invite, reset link.
  db.prepare("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, 'https://push.example/r', 'k', 'a')").run(u.id);
  db.prepare("INSERT INTO notification_channels (user_id, provider, name, enabled, scope, config_json, secret_json) VALUES (?, 'webhook', 'Mine', 1, 'personal', '{}', '{}')").run(u.id);
  db.prepare("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('task', 1, '2099-01-01T10:00:00Z', ?)").run(u.id);
  db.prepare("INSERT INTO invites (token_hash, created_by, expires_at) VALUES (?, ?, ?)").run(createHash('sha256').update(`inv-${u.id}`).digest('hex'), u.id, Date.now() + 3_600_000);
  db.prepare("INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, ?)").run(u.id, createHash('sha256').update(`rst-${u.id}`).digest('hex'), Date.now() + 3_600_000);

  // Outlook account ownership and personal Paperless token.
  db.prepare("INSERT INTO outlook_accounts (name, email, access_token, refresh_token, owner_user_id) VALUES ('Outlook', ?, 'a', 'r', ?)").run(`out-${u.id}@example.test`, u.id);
  const dmsId = Number(db.prepare("INSERT INTO dms_accounts (name, provider, base_url, api_token) VALUES ('DMS', 'paperless', 'https://dms.example', 'tok') RETURNING id").get().id);
  db.prepare('INSERT INTO paperless_user_tokens (account_id, user_id, api_token) VALUES (?, ?, ?)').run(dmsId, u.id, 'personal-tok');

  // Care grants: outgoing (as caregiver) ends, incoming (as subject) stays.
  db.prepare('INSERT INTO health_care_grants (caregiver_id, subject_id) VALUES (?, ?)').run(u.id, other.id);
  db.prepare('INSERT INTO health_care_grants (caregiver_id, subject_id) VALUES (?, ?)').run(other.id, u.id);

  // Pocket-money account, active allowance plan, and pending money redemption.
  db.prepare("INSERT INTO reward_money_accounts (user_id, currency, created_by) VALUES (?, 'EUR', ?)").run(u.id, ADMIN);
  db.prepare("INSERT INTO reward_allowances (user_id, amount_minor, currency, frequency, anchor_day, next_run_date, paused_at, created_by) VALUES (?, 500, 'EUR', 'weekly', 1, '2099-01-05', NULL, ?)").run(u.id, ADMIN);
  const redemptionId = Number(db.prepare(`
    INSERT INTO reward_redemptions (user_id, reward_name, cost, status, requested_by, kind, currency)
    VALUES (?, 'Cash', 100, 'pending', ?, 'withdrawal', 'EUR') RETURNING id
  `).get(u.id, u.id).id);

  assert.equal((await userCall('GET', '/auth/me')).status, 200);
  await deactivate(u);

  const reactivated = await admin('POST', `/auth/users/${u.id}/reactivate`, {});
  assert.equal(reactivated.status, 200);

  // Credentials intentionally preserved across deactivation/reactivation.
  const uRow = row(u.id);
  assert.equal(uRow.oidc_sub, `sub-${u.id}`);
  assert.equal(uRow.oidc_provider, 'https://idp.example/');
  assert.equal(count('SELECT COUNT(*) AS n FROM user_totp WHERE user_id = ? AND confirmed_at IS NOT NULL', u.id), 1);

  assert.equal(count('SELECT COUNT(*) AS n FROM user_passkeys WHERE user_id = ?', u.id), 1);

  // Ended items stay ended.
  assert.equal(sessionsOf(u.id), 0);
  assert.equal((await as({ token: rawToken })('GET', '/tasks')).status, 401);
  assert.equal(count('SELECT COUNT(*) AS n FROM api_tokens WHERE subject_user_id = ? AND revoked_at IS NULL', u.id), 0);
  for (const col of FEED_TOKEN_COLUMNS) {
    assert.equal(uRow[col], null, `${col} stays cleared`);
  }
  assert.equal(count('SELECT COUNT(*) AS n FROM user_recovery_codes WHERE user_id = ?', u.id), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?', u.id), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM notification_channels WHERE user_id = ?', u.id), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM reminders WHERE created_by = ? AND pushed_at IS NULL', u.id), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM invites WHERE created_by = ? AND revoked_at IS NULL', u.id), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ?', u.id), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM outlook_accounts WHERE owner_user_id = ?', u.id), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM paperless_user_tokens WHERE user_id = ?', u.id), 0);

  // Outgoing care grant stays gone; incoming care grant stays in place.
  assert.equal(count('SELECT COUNT(*) AS n FROM health_care_grants WHERE caregiver_id = ? AND subject_id = ?', u.id, other.id), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM health_care_grants WHERE caregiver_id = ? AND subject_id = ?', other.id, u.id), 1);

  // Pocket-money plan stays paused, cancelled redemption stays cancelled.
  const plan = db.prepare('SELECT paused_at FROM reward_allowances WHERE user_id = ?').get(u.id);
  assert.ok(plan?.paused_at, 'pocket-money plan stays paused');
  const red = db.prepare('SELECT status, decision_reason FROM reward_redemptions WHERE id = ?').get(redemptionId);
  assert.deepEqual({ ...red }, { status: 'cancelled', decision_reason: 'account_deactivated' });
});

test('permissions: only admins with CSRF can reactivate', async () => {
  const target = await member('Perm Target');
  const ordinary = await member('Ordinary');
  const child = await member('Child', { family_role: 'child' });
  const guest = await member('Guest');
  db.prepare('INSERT INTO split_expense_guest_users (user_id, group_id, created_by) VALUES (?, NULL, ?)').run(guest.id, ADMIN);
  await deactivate(target);

  // Unauthenticated.
  const anon = await fetch(`${BASE}/api/v1/auth/users/${target.id}/reactivate`, { method: 'POST' });
  assert.equal(anon.status, 401);

  // Non-admin roles.
  for (const who of [ordinary, child, guest]) {
    const sess = await login(who.username, who.password);
    const res = await as(sess)('POST', `/auth/users/${target.id}/reactivate`, {});
    assert.equal(res.status, 403, `${who.name} must get 403`);
  }

  // Missing CSRF.
  const noCsrf = await fetch(`${BASE}/api/v1/auth/users/${target.id}/reactivate`, {
    method: 'POST',
    headers: { Cookie: adminSession.cookie },
  });
  assert.equal(noCsrf.status, 403);

  assert.ok(row(target.id).deactivated_at, 'target stays deactivated');
});

test('edge cases: active account 409, unknown 404, display account 404, bad id 400', async () => {
  const active = await member('Still Active');
  const already = await admin('POST', `/auth/users/${active.id}/reactivate`, {});
  assert.equal(already.status, 409);
  assert.equal(already.body.reason, 'account_already_active');

  const missing = await admin('POST', '/auth/users/999999/reactivate', {});
  assert.equal(missing.status, 404);
  assert.equal(missing.body.reason, 'members_member_not_found');

  const createdDisplay = await admin('POST', '/displays', { display_name: 'Hallway' });
  assert.equal(createdDisplay.status, 201);
  const displayId = createdDisplay.body.data.id;
  const displayRes = await admin('POST', `/auth/users/${displayId}/reactivate`, {});
  assert.equal(displayRes.status, 404);
  assert.equal(displayRes.body.reason, 'members_member_not_found');

  const badId = await admin('POST', '/auth/users/not-a-number/reactivate', {});
  assert.equal(badId.status, 400);
  assert.equal(badId.body.reason, 'validation');
});

test('race and atomicity: concurrent reactivate returns one 200 and one 409; failed write stays deactivated', async () => {
  const u = await member('Race Target');
  await deactivate(u);

  const [first, second] = await Promise.all([
    admin('POST', `/auth/users/${u.id}/reactivate`, {}),
    admin('POST', `/auth/users/${u.id}/reactivate`, {}),
  ]);
  const statuses = [first.status, second.status].sort();
  assert.deepEqual(statuses, [200, 409]);
  const conflict = first.status === 409 ? first : second;
  assert.equal(conflict.body.reason, 'account_already_active');

  // Atomicity check on another deactivated user.
  const u2 = await member('Atomic Target');
  await deactivate(u2);
  const beforeStamp = row(u2.id).deactivated_at;
  db.exec(`
    CREATE TEMP TRIGGER fail_reactivate BEFORE UPDATE OF deactivated_at ON users
    WHEN NEW.id = ${u2.id} AND NEW.deactivated_at IS NULL
    BEGIN SELECT RAISE(ABORT, 'forced reactivate failure'); END;
  `);
  try {
    const failed = await admin('POST', `/auth/users/${u2.id}/reactivate`, {});
    assert.equal(failed.status, 500);
  } finally {
    db.exec('DROP TRIGGER fail_reactivate');
  }
  assert.equal(row(u2.id).deactivated_at, beforeStamp);
});

test('visibility boundary: reactivated member does not see another member private entries', async () => {
  const u = await member('Former Member');
  const other = await member('Private Owner');
  const privateTaskId = Number(db.prepare(`
    INSERT INTO tasks (title, status, visibility, created_by) VALUES ('Other Secret', 'open', 'private', ?) RETURNING id
  `).get(other.id).id);

  await deactivate(u);
  assert.equal((await admin('POST', `/auth/users/${u.id}/reactivate`, {})).status, 200);

  const fresh = await login(u.username, u.password);
  const tasks = await as(fresh)('GET', '/tasks');
  assert.equal(tasks.status, 200);
  assert.equal(tasks.body.data.some((/** @type {any} */ t) => t.id === privateTaskId), false);
});

test('a former administrator who may not see amounts loses the payment tasks on the way back', async () => {
  const u = await member('Former Payer', { system_admin: true });
  db.prepare("INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access) VALUES ('user', ?, 'capability', 'housekeeping_view_amounts', 'none')").run(String(u.id));
  const taskId = Number(db.prepare("INSERT INTO tasks (title, description, status, visibility, created_by) VALUES ('Pay cleaner 120 EUR', 'Wage 120', 'open', 'assignees', ?) RETURNING id").get(ADMIN).id);
  db.prepare("INSERT INTO housekeeping_work_sessions (check_in, created_by, payment_task_id) VALUES ('2026-01-01T08:00:00Z', ?, ?)").run(ADMIN, taskId);
  db.prepare('INSERT INTO task_assignments (task_id, user_id) VALUES (?, ?)').run(taskId, u.id);
  const r = await admin('DELETE', `/auth/users/${u.id}`);
  assert.equal(r.body.outcome, 'deactivated');
  assert.equal((await admin('POST', `/auth/users/${u.id}/reactivate`, {})).status, 200);
  const tasks = await as(await login(u.username, u.password))('GET', '/tasks');
  assert.doesNotMatch(JSON.stringify(tasks.body), /120/);
});

test('what appeared while the account was off does not become valid by reactivating', async () => {
  const u = await member('Late Material');
  const session = await login(u.username, u.password);
  const stored = db.prepare('SELECT * FROM sessions').all().find((/** @type {any} */ r) => JSON.parse(r.sess).userId === u.id);
  await deactivate(u);
  const columns = Object.keys(stored);
  db.prepare(`INSERT INTO sessions (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...Object.values(stored));
  db.prepare("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('task', 1, '2026-01-01T10:00:00Z', ?)").run(u.id);
  assert.equal((await admin('POST', `/auth/users/${u.id}/reactivate`, {})).status, 200);
  assert.equal((await as(session)('GET', '/auth/me')).status, 401);
  assert.equal(count('SELECT COUNT(*) AS n FROM reminders WHERE created_by = ?', u.id), 0);
});
