/**
 * Test: /api/v1/availability through the REAL server (#3071, review of #2405)
 * Purpose: test-availability-routes.js mounts the router on its own, without
 *          the global gates of server/index.js, so it never proved a single
 *          negative case: a display account, a scoped token, and a split
 *          guest all passed its stub middleware regardless of the real
 *          gates. This file hangs the router behind the real stack
 *          (test/server-ready.js) and checks the four cases the review named:
 *          display PUT -> 403, scoped token PUT -> 403, split guest PUT ->
 *          403, and a body `user_id` is ignored (the route always targets the
 *          caller). It also covers the note-visibility rule added alongside
 *          (a session always reads every note: `family` is no member
 *          permission module) and the `reason` now carried on the
 *          hand-rolled 400s.
 * Run: node --test test/test-availability-auth-gates.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { startTestServer, cookieHeader } from './server-ready.js';

const { baseUrl: BASE } = await startTestServer({
  name: 'availability-auth-gates',
  env: { SESSION_SECRET: 'test-availability-auth-gates-secret-min32' },
});
const API = `${BASE}/api/v1`;
const json = { 'Content-Type': 'application/json' };
const db = (await import('../server/db.js')).get();
const { DISPLAY_COOKIE } = await import('../server/services/display-accounts.js');

/**
 * @param {string} username
 * @param {string} password
 * @returns {Promise<{ cookie: string, csrfToken: string }>}
 */
async function login(username, password) {
  const res = await fetch(`${API}/auth/login`, {
    method: 'POST', headers: json, body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200, `login ${username}`);
  const cookie = cookieHeader(res.headers.get('set-cookie'));
  const me = await (await fetch(`${API}/auth/me`, { headers: { Cookie: cookie } })).json();
  return { cookie, csrfToken: me.csrfToken };
}
/** @param {{ cookie: string, csrfToken: string }} s */
const sessionHeaders = (s) => ({ ...json, Cookie: s.cookie, 'X-CSRF-Token': s.csrfToken });

/**
 * @param {{ cookie: string, csrfToken: string }} session
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 * @returns {Promise<{ status: number, body: any }>}
 */
async function call(session, method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method, headers: sessionHeaders(session), ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  let out = null;
  try { out = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: out };
}

function future(offsetSeconds = 3600) {
  return new Date(Date.now() + offsetSeconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

await fetch(`${API}/auth/setup`, {
  method: 'POST', headers: json,
  body: JSON.stringify({ username: 'admin', display_name: 'Admin', password: 'adminpass123' }),
});
const admin = await login('admin', 'adminpass123');

const createdMember = await call(admin, 'POST', '/auth/users', { username: 'member1', display_name: 'Member One', password: 'member1pass1234' });
assert.equal(createdMember.status, 201);
const memberId = createdMember.body.user.id;
const member = await login('member1', 'member1pass1234');

const createdOther = await call(admin, 'POST', '/auth/users', { username: 'member2', display_name: 'Member Two', password: 'member2pass1234' });
assert.equal(createdOther.status, 201);
const otherId = createdOther.body.user.id;
const other = await login('member2', 'member2pass1234');

test('display account: PUT /availability is refused (unmapped module, same gate as a scoped token)', async () => {
  const created = await call(admin, 'POST', '/displays', { display_name: 'Kueche' });
  assert.equal(created.status, 201);
  const issued = await call(admin, 'POST', `/displays/${created.body.data.id}/pairing-code`, {});
  const paired = await fetch(`${API}/displays/pair`, {
    method: 'POST', headers: json, body: JSON.stringify({ code: issued.body.data.code }),
  });
  assert.equal(paired.status, 201);
  const token = decodeURIComponent(String(paired.headers.get('set-cookie') || '').match(new RegExp(`${DISPLAY_COOKIE}=([^;]+)`))?.[1] ?? '');
  const res = await fetch(`${API}/availability`, {
    method: 'PUT', headers: { Cookie: `${DISPLAY_COOKIE}=${token}`, ...json }, body: JSON.stringify({ state: 'busy', expires_at: future() }),
  });
  assert.equal(res.status, 403);
});

test('scoped API token: PUT /availability is refused (least privilege - availability names no module)', async () => {
  const token = 'yuvomi_test_availability_scope_token';
  db.prepare(`
    INSERT INTO api_tokens (name, token_hash, token_prefix, created_by, scopes)
    VALUES ('avail-scope', ?, 'yuvomi_test', 1, ?)
  `).run(crypto.createHash('sha256').update(token).digest('hex'), JSON.stringify(['family:write']));
  const res = await fetch(`${API}/availability`, {
    method: 'PUT', headers: { Authorization: `Bearer ${token}`, ...json }, body: JSON.stringify({ state: 'busy', expires_at: future() }),
  });
  assert.equal(res.status, 403, 'even a token scoped to family:write cannot reach an unmapped path');
});

test('split guest: PUT /availability is refused at the guest gate, before any module question', async () => {
  const groupRes = await call(member, 'POST', '/split-expenses/groups', { name: 'Reise', type: 'travel' });
  assert.equal(groupRes.status, 201);
  const guestRes = await call(member, 'POST', `/split-expenses/groups/${groupRes.body.data.id}/guests`, {
    username: 'guest1', display_name: 'Gast', password: 'guestpass1234',
  });
  assert.equal(guestRes.status, 201);
  const guest = await login('guest1', 'guestpass1234');
  const res = await call(guest, 'PUT', '/availability', { state: 'busy', expires_at: future() });
  assert.equal(res.status, 403);
});

test("a body user_id is ignored: PUT always targets the caller's own row", async () => {
  const exp = future();
  const res = await call(member, 'PUT', '/availability', { state: 'busy', expires_at: exp, user_id: otherId });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.user_id, memberId, 'the row belongs to the caller, not the injected id');
  const othersRow = await call(other, 'GET', '/availability');
  const mine = othersRow.body.data.find((/** @type {{ user_id: number }} */ r) => r.user_id === otherId);
  assert.equal(mine, undefined, "member2's own status was not touched by member1's request");
});

test("GET /availability: a member reads another member's note (family is no member permission module)", async () => {
  await call(member, 'PUT', '/availability', { state: 'away', note: 'At the dentist', expires_at: future() });
  // The premise of the rule: a member cannot be denied `family`, so no session hides a note.
  const perm = await call(admin, 'PUT', `/permissions/user/${otherId}`, { modules: { family: 'none' } });
  assert.equal(perm.status, 400);
  assert.match(String(perm.body?.error), /Unknown module: family/);
  const res = await call(other, 'GET', '/availability');
  assert.equal(res.status, 200);
  const theirRow = res.body.data.find((/** @type {{ user_id: number }} */ r) => r.user_id === memberId);
  assert.equal(theirRow.note, 'At the dentist');
});

test('PUT: the hand-rolled 400s now carry a machine-readable reason', async () => {
  const past = new Date(Date.now() - 60000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const tooFar = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  assert.equal((await call(member, 'PUT', '/availability', { state: 'busy', expires_at: '2099-99-99T00:00:00Z' })).body.reason, 'availability_expiry_invalid');
  assert.equal((await call(member, 'PUT', '/availability', { state: 'busy', expires_at: past })).body.reason, 'availability_expiry_past');
  assert.equal((await call(member, 'PUT', '/availability', { state: 'busy', expires_at: tooFar })).body.reason, 'availability_expiry_too_far');
});
