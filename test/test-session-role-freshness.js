/**
 * Test: The role of a cookie session comes from `users`, not from the session (#2611)
 *
 * Purpose: `requireAuth` took `req.authRole` from `req.session.role`. A
 *          demotion rewrites the session rows that exist at that moment
 *          (`updateUserRoleSessions`), but two paths leave a row with
 *          `role: 'admin'` behind: a login whose `await verifyPassword` spans
 *          the demotion writes the stale role into the new session, and
 *          `POST /auth/oidc/link/start` saves the whole session back via
 *          `INSERT OR REPLACE` after its own `await`. Both are reproduced here
 *          the same way the deactivation suite reproduces a write-back: copy
 *          the session row, demote, insert the copy again.
 *
 * WHAT THE CASES HOLD
 *   1. A written-back admin session of a demoted account is a member session:
 *      admin routes answer 403, `/auth/me` reports `member`.
 *   2. The same written-back session no longer skips module rights: a
 *      sparse `tasks = none` row applies again (403 on a tasks read route).
 *   3. Counter cases: a real admin stays admin even with a `tasks = none` row
 *      on their id, and even when their session row says `member`.
 *   4. What only an admin can hand out ends with the role: API tokens issued
 *      for ANOTHER account and open invitations. Both are revoked with the
 *      demotion, and both are refused when the row says it is not revoked (a
 *      row from a backup). The own token stays, with the rights of a member.
 *
 * Run: npm run test:session-role-freshness
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { startTestServer, cookieHeader } from './server-ready.js';

const { baseUrl: BASE } = await startTestServer({
  name: 'session-role-freshness',
  env: { SESSION_SECRET: 'test-session-role-freshness-secret-32ch', RATE_LIMIT_MAX_ATTEMPTS: '100' },
});
const db = (await import('../server/db.js')).get();

async function login(username, password) {
  const res = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200, `login ${username}`);
  return { cookie: cookieHeader(res.headers.get('set-cookie')), csrfToken: (await res.json()).csrfToken };
}

function as(session) {
  /** @type {Record<string, string>} */
  const headers = session.token
    ? { 'Content-Type': 'application/json', Authorization: `Bearer ${session.token}` }
    : { 'Content-Type': 'application/json', Cookie: session.cookie, 'X-CSRF-Token': session.csrfToken };
  return async (method, path, body) => {
    const res = await fetch(`${BASE}/api/v1${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    let json = null;
    try { json = await res.json(); } catch { /* empty */ }
    return { status: res.status, body: json };
  };
}

await fetch(`${BASE}/api/v1/auth/setup`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', display_name: 'Admin', password: 'adminpass123' }),
});
const admin = as(await login('admin', 'adminpass123'));
const ADMIN = db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id;

let counter = 0;
/** A second administrator through the real route, signed in. */
async function secondAdmin() {
  counter += 1;
  const username = `admin${counter}`;
  const password = `${username}-pass-123`;
  const r = await admin('POST', '/auth/users', { username, display_name: `Admin ${counter}`, password, system_admin: true });
  assert.equal(r.status, 201, `create ${username}`);
  const id = r.body.user.id;
  assert.equal(db.prepare('SELECT role FROM users WHERE id = ?').get(id).role, 'admin', 'precondition: the account is an admin');
  return { id, call: as(await login(username, password)) };
}

function sessionRowsOf(userId) {
  return db.prepare('SELECT * FROM sessions').all().filter((r) => JSON.parse(r.sess).userId === userId);
}

/** Writes session rows back the way `BetterSQLiteStore.set` does. */
function writeBack(rows, patch = {}) {
  for (const row of rows) {
    const data = { ...row, sess: JSON.stringify({ ...JSON.parse(row.sess), ...patch }) };
    const columns = Object.keys(data);
    db.prepare(`INSERT OR REPLACE INTO sessions (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
      .run(...columns.map((c) => data[c]));
  }
}

/** Sparse, as the admin UI writes it: one row for the one module. */
function denyModule(userId, moduleKey) {
  db.prepare(`
    INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
    VALUES ('user', ?, 'module', ?, 'none')
    ON CONFLICT(subject_type, subject_id, resource_type, resource_key) DO UPDATE SET access = excluded.access
  `).run(String(userId), moduleKey);
}

/** Copies the admin session, demotes through the real route, writes the copy back. */
async function demoteWithStaleSession(u) {
  assert.equal((await u.call('GET', '/auth/api-tokens')).status, 200, 'precondition: an admin session');
  const kept = sessionRowsOf(u.id);
  assert.equal(kept.length, 1);
  assert.equal(JSON.parse(kept[0].sess).role, 'admin', 'precondition: the copy says admin');

  const r = await admin('PATCH', `/auth/users/${u.id}`, { system_admin: false });
  assert.equal(r.status, 200, 'demotion');
  assert.equal(db.prepare('SELECT role FROM users WHERE id = ?').get(u.id).role, 'member');

  writeBack(kept);
  assert.equal(JSON.parse(sessionRowsOf(u.id)[0].sess).role, 'admin', 'precondition: the stale role is back in the row');
}

test('a written-back admin session of a demoted account is a member session', async () => {
  const u = await secondAdmin();
  await demoteWithStaleSession(u);

  assert.equal((await u.call('GET', '/auth/api-tokens')).status, 403, 'admin route');
  const created = await u.call('POST', '/auth/users', { username: 'from-a-demoted-admin', display_name: 'X', password: 'from-a-demoted-admin-123' });
  assert.equal(created.status, 403, 'account management');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE username = 'from-a-demoted-admin'").get().n, 0);
  const me = await u.call('GET', '/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.user.role, 'member');
});

test('after the write-back, a module right of the demoted account applies again', async () => {
  const u = await secondAdmin();
  denyModule(u.id, 'tasks');
  // An admin skips module rights; the row is there, but does not apply yet.
  assert.equal((await u.call('GET', '/tasks')).status, 200, 'precondition: admins skip module rights');
  await demoteWithStaleSession(u);

  assert.equal((await u.call('GET', '/tasks')).status, 403, 'tasks = none applies');
});

test('counter case: a real admin stays admin with a tasks = none row on their id', async () => {
  denyModule(ADMIN, 'tasks');
  try {
    assert.equal((await admin('GET', '/tasks')).status, 200);
    assert.equal((await admin('GET', '/auth/api-tokens')).status, 200);
  } finally {
    db.prepare("DELETE FROM access_permissions WHERE subject_type = 'user' AND subject_id = ?").run(String(ADMIN));
  }
});

test('counter case: a real admin stays admin when their session row says member', async () => {
  const u = await secondAdmin();
  writeBack(sessionRowsOf(u.id), { role: 'member' });
  assert.equal(JSON.parse(sessionRowsOf(u.id)[0].sess).role, 'member', 'precondition: the row says member');

  assert.equal((await u.call('GET', '/auth/api-tokens')).status, 200);
  assert.equal((await u.call('GET', '/auth/me')).body.user.role, 'admin');
});

/** @param {any} u */
const demote = (u) => admin('PATCH', `/auth/users/${u.id}`, { system_admin: false });
/** @param {string} token */
const acceptInvite = (token) => as({ cookie: '', csrfToken: '' })('POST', '/auth/invites/accept', { token, password: 'invited-pass-123' });

test('demotion ends tokens issued for other accounts; the own token stays, as a member', async () => {
  const u = await secondAdmin();
  const own = await u.call('POST', '/auth/api-tokens', { name: 'own' });
  const forAdmin = await u.call('POST', '/auth/api-tokens', { name: 'for admin', subject_user_id: ADMIN });
  const fromAdmin = await admin('POST', '/auth/api-tokens', { name: 'from admin', subject_user_id: u.id });
  for (const t of [own, forAdmin, fromAdmin]) {
    assert.equal(t.status, 201);
    assert.equal((await as({ token: t.body.token })('GET', '/auth/users')).status, 200, 'precondition: the token works');
  }
  assert.equal((await admin('PATCH', `/auth/users/${u.id}`, { display_name: 'Renamed' })).status, 200);
  assert.equal((await as({ token: forAdmin.body.token })('GET', '/auth/users')).status, 200, 'an admin who stays admin keeps their tokens');

  assert.equal((await demote(u)).status, 200);
  assert.equal((await as({ token: forAdmin.body.token })('PATCH', `/auth/users/${u.id}`, { system_admin: true })).status, 401);
  assert.equal(db.prepare('SELECT role FROM users WHERE id = ?').get(u.id).role, 'member');
  /** @param {string} name */
  const revokedAt = (name) => db.prepare('SELECT revoked_at FROM api_tokens WHERE created_by = ? AND name = ?').get(u.id, name).revoked_at;
  assert.ok(revokedAt('for admin'), 'revoked, not deleted');
  assert.equal(revokedAt('own'), null);
  assert.equal((await as({ token: own.body.token })('GET', '/tasks')).status, 200, 'the own token still works');
  assert.equal((await as({ token: own.body.token })('GET', '/auth/api-tokens')).status, 403, 'with the rights of a member');
  assert.equal((await as({ token: fromAdmin.body.token })('GET', '/tasks')).status, 200, 'a token issued by an admin stays');
});

test('a token for another account is refused after the demotion even when its row is not revoked', async () => {
  const u = await secondAdmin();
  const t = await u.call('POST', '/auth/api-tokens', { name: 'from a backup', subject_user_id: ADMIN });
  assert.equal(t.status, 201);
  assert.equal((await demote(u)).status, 200);
  db.prepare('UPDATE api_tokens SET revoked_at = NULL WHERE created_by = ?').run(u.id);
  assert.equal((await as({ token: t.body.token })('GET', '/auth/users')).status, 401);
});

test('demotion ends the open invitations of the account; redeemed and foreign ones stay', async () => {
  const u = await secondAdmin();
  const open = await u.call('POST', '/auth/invites', { username: 'invited-one', system_admin: true });
  const redeemed = await u.call('POST', '/auth/invites', { username: 'invited-two' });
  const foreign = await admin('POST', '/auth/invites', { username: 'invited-three' });
  for (const i of [open, redeemed, foreign]) assert.equal(i.status, 201);
  assert.equal((await acceptInvite(redeemed.body.data.token)).status, 201, 'precondition: an invitation can be redeemed');

  assert.equal((await demote(u)).status, 200);
  const refused = await acceptInvite(open.body.data.token);
  assert.equal(refused.status, 400);
  assert.deepEqual(refused.body, { error: 'Invalid or expired token.', code: 400 });
  const rows = db.prepare('SELECT accepted_at, revoked_at FROM invites WHERE created_by = ? ORDER BY id').all(u.id);
  assert.ok(rows[0].revoked_at && !rows[0].accepted_at, 'the open one is revoked');
  assert.ok(rows[1].accepted_at && !rows[1].revoked_at, 'the redeemed one stays as it is');
  assert.equal((await acceptInvite(foreign.body.data.token)).status, 201);
});

test('demotion ends the open display pairing codes of the account', async () => {
  const u = await secondAdmin();
  const made = await u.call('POST', '/displays', { display_name: 'Wall' });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const displayId = made.body.data.id;
  const issued = await u.call('POST', `/displays/${displayId}/pairing-code`, {});
  assert.equal(issued.status, 201, JSON.stringify(issued.body));
  const open = () => db.prepare('SELECT COUNT(*) AS n FROM display_pairing_codes WHERE created_by = ? AND used_at IS NULL').get(u.id).n;
  assert.equal(open(), 1, 'precondition: an open code');
  assert.equal((await demote(u)).status, 200);
  assert.equal(open(), 0);
});

test('an invitation is refused after the demotion even when its row is not revoked', async () => {
  const u = await secondAdmin();
  const open = await u.call('POST', '/auth/invites', { username: 'invited-four', system_admin: true });
  assert.equal(open.status, 201);
  assert.equal((await demote(u)).status, 200);
  db.prepare('UPDATE invites SET revoked_at = NULL WHERE created_by = ?').run(u.id);
  const preview = await as({ cookie: '', csrfToken: '' })('GET', `/auth/invites/preview?token=${open.body.data.token}`);
  assert.deepEqual(preview.body.data, { valid: false });
  assert.equal((await acceptInvite(open.body.data.token)).status, 400);
  const listed = (await admin('GET', '/auth/invites')).body.data.invites.map((/** @type {any} */ i) => i.username);
  assert.ok(!listed.includes('invited-four'), 'and it is not listed as open');
});
