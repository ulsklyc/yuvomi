/**
 * Test: what a sign-in leaves behind ends with it
 *
 * A session, a waiting second factor, a reset link, an SSO link, a feed
 * address: each is an access of its own. The cases hold which of them ends when,
 * and that nothing brings an ended one back.
 *
 *   - a session that was ended while a request of it was still running stays ended
 *   - the second step of a sign-in belongs to the password that was proven
 *   - a reset link ends with a new password and with a new address
 *   - removing the SSO link ends the other sessions and signed-in devices
 *   - an SSO link is started from a browser session only
 *   - a feed address is renewed by a reset and by an administrator, not by the
 *     person's own password change
 *   - a session nobody signed in to lives an hour, not ninety days
 *   - a sign-in form of another page is refused, a wrong pairing code ends nothing
 *   - a first SSO sign-in follows the main address of an account only
 *
 * The real server; only `openid-client` is replaced (as in test-oidc-email-link.js).
 * Run: npm run test:ended-access
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { startTestServer, cookieHeader } from './server-ready.js';

delete process.env.AUTH_ALLOW_PASSWORD_LOGIN;
delete process.env.OIDC_ALLOW_SIGNUP;
delete process.env.OIDC_TRUST_EMAIL_WITHOUT_VERIFIED_CLAIM;

/** What the provider answers next; `during` runs while the callback waits for it. */
/** @type {{ claims: any, userinfo: any, during: (() => void) | null }} */
let idp = { claims: {}, userinfo: {}, during: null };
mock.module('openid-client', {
  namedExports: {
    discovery: async () => ({ issuer: 'https://idp.example/' }),
    ClientSecretBasic: () => () => {},
    randomState: () => 'test-state',
    randomNonce: () => 'test-nonce',
    randomPKCECodeVerifier: () => 'test-verifier',
    calculatePKCECodeChallenge: async () => 'test-challenge',
    buildAuthorizationUrl: () => new URL('https://idp.example/authorize'),
    authorizationCodeGrant: async () => { idp.during?.(); return { access_token: 't', claims: () => idp.claims }; },
    fetchUserInfo: async () => idp.userinfo,
  },
});

const { baseUrl } = await startTestServer({
  name: 'ended-access',
  env: {
    SESSION_SECRET: 'ended-access-secret-ended-access-secret',
    RATE_LIMIT_MAX_ATTEMPTS: '1000',
    OIDC_ISSUER: 'https://idp.example/',
    OIDC_CLIENT_ID: 'yuvomi',
    OIDC_CLIENT_SECRET: 'shh',
    OIDC_REDIRECT_URI: 'http://127.0.0.1/api/v1/auth/oidc/callback',
  },
});
const db = (await import('../server/db.js')).get();
const twoFactor = await import('../server/services/two-factor.js');
const { generateCode } = await import('../server/utils/totp.js');
const { passwordResetService } = await import('../server/services/password-reset.js');
const displays = await import('../server/services/display-accounts.js');

/** @typedef {{ cookie: string, csrf?: string }} Session */

/**
 * @param {string} method @param {string} path
 * @param {{ as?: Session | null, headers?: Record<string, string>, body?: unknown }} [options]
 */
async function call(method, path, { as = null, headers = {}, body } = {}) {
  const res = await fetch(`${baseUrl}/api/v1${path}`, {
    method,
    redirect: 'manual',
    headers: {
      ...(body === undefined || typeof body === 'string' ? {} : { 'Content-Type': 'application/json' }),
      ...(as ? { Cookie: as.cookie, ...(as.csrf ? { 'X-CSRF-Token': as.csrf } : {}) } : {}),
      ...headers,
    },
    body: body === undefined || typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  /** @type {any} */
  let json = null;
  try { json = JSON.parse(text); } catch { /* a redirect has no body */ }
  return { status: res.status, body: json, cookie: cookieHeader(res.headers.get('set-cookie')), location: res.headers.get('location') };
}

/** @param {string} username @param {string} password @returns {Promise<Session>} */
async function login(username, password) {
  const res = await call('POST', '/auth/login', { body: { username, password } });
  assert.equal(res.status, 200, `login ${username}: ${JSON.stringify(res.body)}`);
  const me = await call('GET', '/auth/me', { as: { cookie: res.cookie } });
  return { cookie: res.cookie, csrf: me.body.csrfToken };
}
/** @param {Session} as */
const signedIn = async (as) => (await call('GET', '/auth/me', { as })).status === 200;
/** @param {string} cookie */
const sidOf = (cookie) => {
  const signed = decodeURIComponent(/yuvomi\.sid=([^;]+)/.exec(cookie)?.[1] ?? '');
  return signed.slice(2, signed.lastIndexOf('.'));
};

assert.equal((await call('POST', '/auth/setup', { body: { username: 'admin', display_name: 'Admin', password: 'admin-pass-123' } })).status, 201);
const admin = await login('admin', 'admin-pass-123');

let serial = 0;
/** A member with a password, optionally with the second factor on. @param {{ email?: string, totp?: boolean }} [options] */
async function member({ email, totp = false } = {}) {
  const username = `member${++serial}`;
  const password = `${username}-pass-123`;
  const res = await call('POST', '/auth/users', { as: admin, body: { username, display_name: username, password, ...(email ? { email } : {}) } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const id = res.body.user.id;
  let secret = '';
  if (totp) {
    secret = twoFactor.beginSetup(db, { id, username }).secret;
    // One step back: the same code must still be good for the sign-in.
    twoFactor.confirmSetup(db, id, generateCode(secret, Date.now() - 30_000), { nowMs: Date.now() - 30_000 });
  }
  return { id, username, password, secret };
}
/** @param {{ id: number }} who @param {string | null} [provider] */
const link = (who, provider = 'https://idp.example/') => {
  db.prepare('UPDATE users SET oidc_sub = ?, oidc_provider = ? WHERE id = ?').run(`sub-${who.id}`, provider, who.id);
  return `sub-${who.id}`;
};
/** @param {string} sub @param {any} [userinfo] */
const answer = (sub, userinfo = {}) => {
  idp = { claims: { iss: 'https://idp.example/', sub }, userinfo: { sub, name: 'Someone', ...userinfo }, during: null };
};
/** Start and callback of a sign-in with SSO, in the browser of `as` if given. @param {Session | null} [as] */
async function sso(as = null) {
  const start = await call('GET', '/auth/oidc/start', { as });
  assert.equal(start.status, 302);
  return call('GET', '/auth/oidc/callback?code=c&state=test-state', { as: { cookie: start.cookie || as?.cookie || '' } });
}

test('a session that was ended while its SSO callback waited stays ended', async () => {
  for (const outcome of ['refused by the provider', 'account with a second factor']) {
    const victim = await member();
    const stolen = await login(victim.username, victim.password);
    const other = await member({ totp: true });
    answer(link(other));
    idp.during = () => {
      db.prepare('DELETE FROM sessions WHERE sid = ?').run(sidOf(stolen.cookie));
      if (outcome === 'refused by the provider') throw new Error('invalid_grant');
    };
    await sso(stolen);
    assert.equal(await signedIn(stolen), false, outcome);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE sid = ?').get(sidOf(stolen.cookie)).n, 0, outcome);
  }
});

test('the first step of a sign-in with a second factor opens a session of its own', async () => {
  const first = await member();
  const before = await login(first.username, first.password);
  const second = await member({ totp: true });
  const step = await call('POST', '/auth/login', { as: { cookie: before.cookie }, body: { username: second.username, password: second.password } });
  assert.equal(step.body.twoFactorRequired, true, JSON.stringify(step.body));
  assert.ok(step.cookie && sidOf(step.cookie) !== sidOf(before.cookie), 'a new session id');
  const done = await call('POST', '/auth/2fa/verify', { as: { cookie: step.cookie }, body: { code: generateCode(second.secret) } });
  assert.equal(done.status, 200, JSON.stringify(done.body));
});

test('the second step belongs to the password that was proven', async () => {
  const who = await member({ totp: true });
  const waiting = await call('POST', '/auth/login', { body: { username: who.username, password: who.password } });
  assert.equal(waiting.body.twoFactorRequired, true);
  const { hashPassword } = await import('../server/utils/password.js');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword('another-pass-123'), who.id);
  const late = await call('POST', '/auth/2fa/verify', { as: { cookie: waiting.cookie }, body: { code: generateCode(who.secret) } });
  assert.deepEqual([late.status, late.body.reason], [401, 'two_factor_no_pending_sign_in'], JSON.stringify(late.body));
  // The code was not used up: the sign-in with the new password takes it.
  const again = await call('POST', '/auth/login', { body: { username: who.username, password: 'another-pass-123' } });
  assert.equal((await call('POST', '/auth/2fa/verify', { as: { cookie: again.cookie }, body: { code: generateCode(who.secret) } })).status, 200);
});

test('a sign-in waiting for its second step ends with the way it came in on', async () => {
  const who = await member({ totp: true });
  answer(link(who));
  const waiting = await sso();
  assert.equal(waiting.location, '/login?two_factor=1');
  const bystander = await member({ totp: true });
  const other = await call('POST', '/auth/login', { body: { username: bystander.username, password: bystander.password } });

  const first = await call('POST', '/auth/login', { body: { username: who.username, password: who.password } });
  const done = await call('POST', '/auth/2fa/verify', { as: { cookie: first.cookie }, body: { code: generateCode(who.secret) } });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const session = { cookie: done.cookie, csrf: done.body.csrfToken };
  assert.equal((await call('DELETE', '/auth/oidc/link', { as: session })).status, 200);

  const late = await call('POST', '/auth/2fa/verify', { as: { cookie: waiting.cookie }, body: { code: twoFactor.regenerateRecoveryCodes(db, who.id).recovery_codes[0] } });
  assert.deepEqual([late.status, late.body.reason], [401, 'two_factor_no_pending_sign_in'], JSON.stringify(late.body));
  assert.equal(await signedIn(session), true);
  const kept = await call('POST', '/auth/2fa/verify', { as: { cookie: other.cookie }, body: { code: generateCode(bystander.secret) } });
  assert.equal(kept.status, 200, 'the sign-in of somebody else goes on');
});

test('a reset link ends with a new password and with a new address', async () => {
  /** @param {number} id */
  const issue = (id) => passwordResetService.createToken(db, id).token;
  /** @param {string} token */
  const valid = (token) => passwordResetService.verifyToken(db, token) !== null;

  const own = await member({ email: 'own@example.org' });
  const session = await login(own.username, own.password);
  let token = issue(own.id);
  assert.equal((await call('PATCH', '/auth/me/password', { as: session, body: { current_password: own.password, new_password: 'fresh-pass-1234' } })).status, 200);
  assert.equal(valid(token), false, 'own password change');

  token = issue(own.id);
  const same = await call('PATCH', '/auth/me/profile', { as: session, body: { display_name: 'Renamed', email: 'own@example.org' } });
  assert.equal(same.status, 200, JSON.stringify(same.body));
  assert.equal(valid(token), true, 'the same address leaves it');
  assert.equal((await call('PATCH', '/auth/me/profile', { as: session, body: { display_name: 'Renamed', email: 'new@example.org' } })).status, 200);
  assert.equal(valid(token), false, 'address in the profile');

  token = issue(own.id);
  const contact = db.prepare('SELECT id, name FROM contacts WHERE family_user_id = ?').get(own.id);
  const put = await call('PUT', `/contacts/${contact.id}`, { as: session, body: { name: contact.name, email: 'third@example.org' } });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal(valid(token), false, 'address in the contact');

  token = issue(own.id);
  const set = await call('PATCH', `/auth/users/${own.id}`, { as: admin, body: { password: 'by-admin-pass-123' } });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(valid(token), false, 'password set by an administrator');
});

test('removing the SSO link ends the other sessions and devices, not the own session', async () => {
  const who = await member();
  const here = await login(who.username, who.password);
  const there = await login(who.username, who.password);
  const device = await call('POST', '/auth/devices', { as: there, body: { name: 'phone', platform: 'ios', device_id: `ended-access-device-${who.id}` } });
  assert.equal(device.status, 201, JSON.stringify(device.body));
  const phone = { Authorization: `Bearer ${device.body.credential}` };
  assert.equal((await call('GET', '/auth/me', { headers: phone })).status, 200);
  link(who);
  assert.equal((await call('DELETE', '/auth/oidc/link', { as: here })).status, 200);
  assert.deepEqual([await signedIn(here), await signedIn(there), (await call('GET', '/auth/me', { headers: phone })).status], [true, false, 401]);
});

test('an SSO link is started from a browser session, not with a token', async () => {
  const who = await member();
  const value = 'yuvomi_ended_access_full_token';
  db.prepare('INSERT INTO api_tokens (name, token_hash, token_prefix, created_by, subject_user_id) VALUES (?, ?, ?, 1, ?)')
    .run('full', createHash('sha256').update(value).digest('hex'), 'yuvomi_e', who.id);
  // With a session cookie nobody is signed in to: that is where the link would be kept.
  const anonymous = await call('GET', '/auth/oidc/start');
  const res = await call('POST', '/auth/oidc/link/start', { as: { cookie: anonymous.cookie }, headers: { Authorization: `Bearer ${value}` }, body: {} });
  assert.deepEqual([res.status, res.body.reason], [403, 'browser_session_required'], JSON.stringify(res.body));
  const session = await login(who.username, who.password);
  assert.equal((await call('POST', '/auth/oidc/link/start', { as: session, body: {} })).status, 200);
});

const FEED_COLUMNS = ['calendar_feed_token', 'birthday_feed_token', 'inventory_deadlines_feed_token', 'cycle_feed_token', 'schedule_feed_token', 'meal_feed_token', 'waste_feed_token'];

test('feed addresses: renewed by a reset and by an administrator, kept by an own password change', async () => {
  const who = await member();
  const seeded = FEED_COLUMNS.slice(0, -1);
  /** @param {string} tag */
  const seed = (tag) => db.prepare(`UPDATE users SET ${FEED_COLUMNS.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`)
    .run(...FEED_COLUMNS.map((c) => (seeded.includes(c) ? `${tag}-${c}-${who.id}` : null)), who.id);
  const read = () => db.prepare(`SELECT ${FEED_COLUMNS.join(', ')} FROM users WHERE id = ?`).get(who.id);
  /** @param {string} what @param {string} tag */
  const renewed = (what, tag) => {
    const row = read();
    for (const column of seeded) assert.ok(row[column] && !row[column].startsWith(tag) && row[column].length >= 40, `${what}: ${column} ${row[column]}`);
    assert.equal(row.waste_feed_token, null, `${what}: a feed that is off stays off`);
    assert.equal(new Set(seeded.map((c) => row[c])).size, seeded.length, what);
  };

  const session = await login(who.username, who.password);
  seed('own');
  const kept = read();
  assert.equal((await call('PATCH', '/auth/me/password', { as: session, body: { current_password: who.password, new_password: 'fresh-pass-1234' } })).status, 200);
  assert.deepEqual(read(), kept, 'own password change');
  assert.equal((await call('POST', '/auth/logout-others', { as: session, body: {} })).status, 200);
  assert.deepEqual(read(), kept, 'sign out elsewhere');

  const { token } = passwordResetService.createToken(db, who.id);
  assert.equal((await call('POST', '/auth/reset-password', { body: { token, password: 'reset-pass-1234' } })).status, 200);
  renewed('reset by link', 'own');

  seed('admin');
  assert.equal((await call('PATCH', `/auth/users/${who.id}`, { as: admin, body: { password: 'by-admin-pass-123' } })).status, 200);
  renewed('password set by an administrator', 'admin');

  seed('signout');
  assert.equal((await call('POST', `/auth/users/${who.id}/devices/sign-out`, { as: admin, body: {} })).status, 200);
  renewed('signed out by an administrator', 'signout');
});

test('a session nobody signed in to lives an hour', async () => {
  const start = await call('GET', '/auth/oidc/start');
  const expires = () => db.prepare('SELECT expired_at FROM sessions WHERE sid = ?').get(sidOf(start.cookie)).expired_at - Date.now();
  assert.ok(expires() > 5 * 60_000 && expires() <= 60 * 60_000, `${expires()} ms`);
  // A later request slides it by the same measure, not to ninety days.
  await call('GET', '/auth/oidc/config', { as: { cookie: start.cookie } });
  assert.ok(expires() <= 60 * 60_000, `${expires()} ms after a second request`);
  const real = await login('admin', 'admin-pass-123');
  const left = db.prepare('SELECT expired_at FROM sessions WHERE sid = ?').get(sidOf(real.cookie)).expired_at - Date.now();
  assert.ok(left > 80 * 24 * 60 * 60_000, 'a signed-in session keeps its time');
});

test('a sign-in form of another page is refused, a client without a browser may send one', async () => {
  const who = await member();
  const form = new URLSearchParams({ username: who.username, password: who.password }).toString();
  const type = { 'Content-Type': 'application/x-www-form-urlencoded' };
  for (const from of [{ Origin: 'https://elsewhere.example' }, { Origin: 'null' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
    const res = await call('POST', '/auth/login', { headers: /** @type {any} */ ({ ...type, ...from }), body: form });
    assert.equal(res.status, 403, JSON.stringify(from));
    assert.equal(res.cookie, '', 'no session cookie');
  }
  assert.equal((await call('POST', '/auth/login', { headers: type, body: form })).status, 200);
  const json = await call('POST', '/auth/login', { headers: { Origin: baseUrl }, body: { username: who.username, password: who.password } });
  assert.equal(json.status, 200, 'the page itself sends JSON');
});

test('a wrong pairing code leaves the session alone, a right one ends it', async () => {
  const session = await login('admin', 'admin-pass-123');
  assert.equal((await call('POST', '/displays/pair', { as: session, body: { code: 'AAAAACCCCC' } })).status, 400);
  assert.equal(await signedIn(session), true);
  const display = await call('POST', '/displays', { as: admin, body: { display_name: 'Kitchen' } });
  assert.equal(display.status, 201, JSON.stringify(display.body));
  const { code } = displays.issuePairingCode(db, display.body.data.id, 1);
  assert.equal((await call('POST', '/displays/pair', { as: session, body: { code } })).status, 201);
  assert.equal(await signedIn(session), false);
});

test('a first SSO sign-in follows the main address of an account, not a further one of a member', async () => {
  const early = await member({ email: 'early@example.org' });
  const contact = db.prepare('SELECT id FROM contacts WHERE family_user_id = ?').get(early.id).id;
  db.prepare("INSERT INTO contact_emails (contact_id, label, value, is_primary) VALUES (?, 'work', 'newcomer@example.org', 0)").run(contact);
  const only = await call('PATCH', `/auth/users/${early.id}`, { as: admin, body: { sso_only: true, email: 'early@example.org' } });
  assert.equal(only.status, 200, JSON.stringify(only.body));

  answer('sub-newcomer', { email: 'newcomer@example.org', email_verified: true, preferred_username: 'newcomer' });
  await sso();
  assert.equal(db.prepare('SELECT oidc_sub FROM users WHERE id = ?').get(early.id).oidc_sub, null, 'the other account stays unlinked');
  assert.equal(db.prepare("SELECT username FROM users WHERE oidc_sub = 'sub-newcomer'").get()?.username, 'newcomer');

  answer('sub-early', { email: 'early@example.org', email_verified: true });
  await sso();
  assert.equal(db.prepare('SELECT oidc_sub FROM users WHERE id = ?').get(early.id).oidc_sub, 'sub-early', 'the main address still links');
});

test('an address the provider calls unverified never links, however it writes the claim', async () => {
  process.env.OIDC_TRUST_EMAIL_WITHOUT_VERIFIED_CLAIM = 'true';
  try {
    let n = 0;
    for (const [claim, links] of /** @type {[unknown, boolean][]} */ ([['false', false], [false, false], [0, false], ['no', false], ['true', true], [true, true], [undefined, true], [null, true]])) {
      const email = `claim${++n}@example.org`;
      const who = await member({ email });
      db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run((await import('../server/services/oidc.js')).OIDC_PASSWORD_SENTINEL, who.id);
      answer(`sub-claim-${n}`, { email, email_verified: claim });
      await sso();
      assert.equal(db.prepare('SELECT oidc_sub FROM users WHERE id = ?').get(who.id).oidc_sub === `sub-claim-${n}`, links, JSON.stringify(claim));
    }
  } finally {
    delete process.env.OIDC_TRUST_EMAIL_WITHOUT_VERIFIED_CLAIM;
  }
});
