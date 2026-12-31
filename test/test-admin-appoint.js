/**
 * Test: Who may appoint - the ways to an administrator account need a browser sign-in
 * Purpose: `appoint` in server/authorize/ (the admin role AND a signed-in
 *          browser session). Asked where an account becomes an administrator,
 *          where the sign-in of an administrator account changes (password,
 *          SSO only, Home Assistant binding, email address), and by the mail
 *          server, the restore and the database key.
 *
 *          Every way runs over the REAL server (test/server-ready.js) three
 *          times: with a token without scopes (403, nothing written), with the
 *          same token through `call_api_operation` of /mcp (the same refusal,
 *          nothing written), and from the browser session (as before). Beside
 *          them what stays open to a token: an ordinary account, taking the
 *          admin role away, and a form sent back with unchanged fields.
 * Run: npm run test:admin-appoint
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto, { createHash } from 'node:crypto';

import { startTestServer, cookieHeader } from './server-ready.js';
import { generateCode } from '../server/utils/totp.js';

const HA_ID = (/** @type {number} */ n) => String(n).padStart(32, 'a');
const { baseUrl: BASE } = await startTestServer({
  name: 'admin-appoint',
  env: {
    SESSION_SECRET: 'test-admin-appoint-secret-32-chars',
    HOMEASSISTANT_URL: 'http://ha.invalid:8123',
    BASE_URL: 'http://yuvomi.invalid',
    OIDC_ISSUER: '', OIDC_CLIENT_ID: '', OIDC_CLIENT_SECRET: '', OIDC_REDIRECT_URI: '',
    EMAIL_SMTP_HOST: '', EMAIL_SMTP_PORT: '', EMAIL_SMTP_SECURE: '', EMAIL_SMTP_USER: '', EMAIL_SMTP_PASS: '',
    EMAIL_FROM_ADDRESS: '', EMAIL_FROM_NAME: '',
    WEBDAV_BACKUP_ENABLED: '', WEBDAV_BACKUP_URL: '', WEBDAV_BACKUP_USERNAME: '', WEBDAV_BACKUP_PASSWORD: '',
    WEBDAV_BACKUP_PATH: '', WEBDAV_BACKUP_KEEP: '',
  },
});
process.env.MCP_INTERNAL_BASE_URL = BASE;

const db = (await import('../server/db.js')).get();
const { hashPassword } = await import('../server/utils/password.js');
const cardav = await import('../server/services/cardav-sync.js');

const REFUSED = {
  error: 'Only a signed-in browser session can do this.',
  code: 403,
  reason: 'browser_session_required',
};

let address = 0;
/**
 * @param {string} method @param {string} path
 * @param {{ headers?: Record<string, string>, body?: unknown }} [options]
 * @returns {Promise<{ status: number, body: any, headers: Headers }>}
 */
async function http(method, path, { headers = {}, body } = {}) {
  address += 1;
  const binary = body instanceof Uint8Array;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'X-Forwarded-For': `10.32.${Math.floor(address / 250)}.${(address % 250) + 1}`,
      ...(body === undefined ? {} : { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : binary ? /** @type {any} */ (body) : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: res.status, body: parsed, headers: res.headers };
}

const setup = await http('POST', '/api/v1/auth/setup', { body: { username: 'admin', display_name: 'Admin', password: 'admin-pass-123' } });
assert.equal(setup.status, 201);
const signIn = await http('POST', '/api/v1/auth/login', { body: { username: 'admin', password: 'admin-pass-123' } });
assert.equal(signIn.status, 200);
const browser = { Cookie: cookieHeader(signIn.headers.get('set-cookie')), 'X-CSRF-Token': signIn.body.csrfToken };
const adminId = db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id;

/** @param {string} value @param {number} owner @param {string[] | null} [scopes] */
function mintToken(value, owner, scopes = null) {
  db.prepare('INSERT INTO api_tokens (name, token_hash, token_prefix, created_by, subject_user_id, scopes) VALUES (?, ?, ?, ?, ?, ?)')
    .run(value, createHash('sha256').update(value).digest('hex'), value.slice(0, 12), adminId, owner, scopes && JSON.stringify(scopes));
  return { Authorization: `Bearer ${value}` };
}
const token = mintToken('yuvomi_admin_appoint_full', adminId);

const HASH = await hashPassword('stored-pass-123');
let serial = 0;
/**
 * An account with a contact card and a second address.
 * @param {'admin' | 'member'} role
 */
function account(role) {
  serial += 1;
  const username = `${role}${serial}`;
  const email = `${username}@example.org`;
  const id = Number(db.prepare(`
    INSERT INTO users (username, display_name, password_hash, role, family_role) VALUES (?, ?, ?, ?, 'other')
  `).run(username, username, HASH, role).lastInsertRowid);
  const contact = Number(db.prepare("INSERT INTO contacts (name, category, email, family_user_id) VALUES (?, 'misc', ?, ?)")
    .run(username, email, id).lastInsertRowid);
  db.prepare("INSERT INTO contact_emails (contact_id, label, value, is_primary) VALUES (?, 'work', ?, 0)").run(contact, `second-${email}`);
  return { id, username, email, contact, n: serial };
}
/** @param {'admin' | 'member'} role */
function housekeeper(role) {
  const person = account(role);
  const worker = Number(db.prepare('INSERT INTO housekeeping_workers (user_id) VALUES (?)').run(person.id).lastInsertRowid);
  return { ...person, worker };
}

/** Everything a sign-in depends on, plus the mail server and the target of the backups. */
const state = () => JSON.stringify([
  db.prepare('SELECT id, username, display_name, password_hash, role, oidc_sub, oidc_provider FROM users ORDER BY id').all(),
  db.prepare('SELECT id, name, email, family_user_id FROM contacts ORDER BY id').all(),
  db.prepare('SELECT contact_id, value FROM contact_emails ORDER BY contact_id, value').all(),
  db.prepare('SELECT id, role FROM invites ORDER BY id').all(),
  db.prepare("SELECT key, value FROM sync_config WHERE key LIKE 'email_%' OR key LIKE 'webdav_backup_%' ORDER BY key").all(),
]);

/**
 * @param {Record<string, string>} headers
 * @param {string} method @param {string} path the path of the OpenAPI document
 * @param {{ params?: Record<string, unknown>, body?: any }} call
 */
async function mcp(headers, method, path, { params, body }) {
  const binary = body instanceof Uint8Array;
  const res = await http('POST', '/mcp', {
    headers: { ...headers, Accept: 'application/json, text/event-stream' },
    body: {
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: {
        name: 'call_api_operation',
        arguments: {
          method, path, path_params: params ?? {},
          ...(body === undefined ? {} : binary ? { content_data: Buffer.from(body).toString('base64') } : { payload: body }),
        },
      },
    },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return { failed: res.body.result.isError === true, text: res.body.result.content?.[0]?.text ?? '' };
}

/** @param {string} path @param {Record<string, unknown>} [params] */
const url = (path, params = {}) => path.replace(/\{(\w+)\}/g, (_all, key) => String(params[key]));

const USERS = '/api/v1/auth/users';
const USER = '/api/v1/auth/users/{id}';
const PROFILE = '/api/v1/auth/me/profile';
const CONTACT = '/api/v1/contacts/{id}';
const WORKER = '/api/v1/housekeeping/worker';
const EMAIL = '/api/v1/email/config';
const WEBDAV = '/api/v1/backup/webdav/config';
let fresh = 0;
const newName = () => `new-account-${fresh += 1}`;

/**
 * @typedef {{ method: string, path: string, params?: Record<string, unknown>, body?: any }} Call
 * @type {{ name: string, call: () => Call, browser: number }[]}
 */
const WAYS = [
  { name: 'create an administrator', browser: 201,
    call: () => ({ method: 'POST', path: USERS, body: { username: newName(), display_name: 'New', password: 'fresh-pass-123', system_admin: true } }) },
  { name: 'invite an administrator', browser: 201,
    call: () => ({ method: 'POST', path: '/api/v1/auth/invites', body: { username: newName(), system_admin: true } }) },
  { name: 'make a member an administrator', browser: 200,
    call: () => ({ method: 'PATCH', path: USER, params: { id: account('member').id }, body: { system_admin: true } }) },
  { name: 'set the password of an administrator', browser: 200,
    call: () => ({ method: 'PATCH', path: USER, params: { id: account('admin').id }, body: { password: 'other-pass-123' } }) },
  { name: 'set the password of an administrator while taking the role away', browser: 200,
    call: () => ({ method: 'PATCH', path: USER, params: { id: account('admin').id }, body: { password: 'other-pass-123', system_admin: false } }) },
  { name: 'turn an administrator to SSO only', browser: 200,
    call: () => ({ method: 'PATCH', path: USER, params: { id: account('admin').id }, body: { sso_only: true } }) },
  { name: 'bind an administrator to a Home Assistant user', browser: 200,
    call: () => { const a = account('admin'); return { method: 'PATCH', path: USER, params: { id: a.id }, body: { homeassistant_user_id: HA_ID(a.n) } }; } },
  { name: 'change the email of an administrator', browser: 200,
    call: () => ({ method: 'PATCH', path: USER, params: { id: account('admin').id }, body: { email: `${newName()}@example.org` } }) },
  { name: 'clear the email of an administrator', browser: 200,
    call: () => ({ method: 'PATCH', path: USER, params: { id: account('admin').id }, body: { email: '' } }) },
  { name: 'change the own email of an administrator', browser: 200,
    call: () => ({ method: 'PATCH', path: PROFILE, body: { email: `${newName()}@example.org` } }) },
  { name: 'change the email on the contact of an administrator', browser: 200,
    call: () => { const a = account('admin'); return { method: 'PUT', path: CONTACT, params: { id: a.contact }, body: { name: a.username, email: `${newName()}@example.org` } }; } },
  { name: 'add a further email to the contact of an administrator', browser: 200,
    call: () => { const a = account('admin'); return { method: 'PUT', path: CONTACT, params: { id: a.contact }, body: { name: a.username, emails: [{ label: 'work', value: `${newName()}@example.org` }] } }; } },
  { name: 'change the email of an administrator over the housekeeper profile', browser: 200,
    call: () => { const a = housekeeper('admin'); return { method: 'POST', path: WORKER, body: { id: a.worker, display_name: a.username, daily_rate: 1, email: `${newName()}@example.org` } }; } },
  { name: 'change the mail server', browser: 200,
    call: () => ({ method: 'PUT', path: EMAIL, body: { host: `${newName()}.example.org` } }) },
  { name: 'change the password of the mail server', browser: 200,
    call: () => ({ method: 'PUT', path: EMAIL, body: { pass: newName() } }) },
  { name: 'point the scheduled backups at another server', browser: 200,
    call: () => ({ method: 'PUT', path: WEBDAV, body: { enabled: true, url: `https://${newName()}.invalid`, username: 'dav', password: newName() } }) },
  // The browser gets as far as the file: it is no backup.
  { name: 'restore a backup', browser: 400,
    call: () => ({ method: 'POST', path: '/api/v1/backup/restore', body: new Uint8Array([1, 2, 3]) }) },
  { name: 'read the database key', browser: 200,
    call: () => ({ method: 'GET', path: '/api/v1/backup/database-key' }) },
];

/**
 * The own account of the administrator behind the token: its password and its
 * SSO link. Last, they change what the browser session signed in with.
 */
WAYS.push(
  { name: 'remove the own SSO link of an administrator', browser: 200,
    call: () => {
      db.prepare("UPDATE users SET oidc_sub = 'own-sub', oidc_provider = 'homeassistant' WHERE id = ?").run(adminId);
      return { method: 'DELETE', path: '/api/v1/auth/oidc/link' };
    } },
  { name: 'change the own password of an administrator', browser: 200,
    call: () => ({ method: 'PATCH', path: '/api/v1/auth/me/password', body: { current_password: 'admin-pass-123', new_password: 'fresh-pass-1234' } }) },
);

for (const way of WAYS) {
  test(`${way.name}: a token is refused, the browser is not`, async () => {
    let c = way.call();
    let before = state();
    const direct = await http(c.method, url(c.path, c.params), { headers: token, body: c.body });
    assert.deepEqual({ status: direct.status, body: direct.body }, { status: 403, body: REFUSED });
    assert.equal(state(), before, 'a refused token wrote something');

    c = way.call();
    before = state();
    const bridged = await mcp(token, c.method, c.path, c);
    assert.ok(bridged.failed, bridged.text);
    assert.match(bridged.text, /\[reason: browser_session_required\]/);
    assert.equal(state(), before, 'a refused MCP call wrote something');

    const signedIn = await http(c.method, url(c.path, c.params), { headers: browser, body: c.body });
    assert.equal(signedIn.status, way.browser, JSON.stringify(signedIn.body));
    if (way.browser < 300 && c.method !== 'GET') assert.notEqual(state(), before, 'the browser wrote nothing');
  });
}

/** What a token keeps: the ordinary account, and less of an administrator. @type {{ name: string, status: number, call: () => Call }[]} */
const OPEN = [
  { name: 'create a member', status: 201,
    call: () => ({ method: 'POST', path: USERS, body: { username: newName(), display_name: 'New', password: 'fresh-pass-123', system_admin: false, email: `${newName()}@example.org` } }) },
  { name: 'invite a member', status: 201,
    call: () => ({ method: 'POST', path: '/api/v1/auth/invites', body: { username: newName() } }) },
  { name: 'change password, email and binding of a member', status: 200,
    call: () => { const m = account('member'); return { method: 'PATCH', path: USER, params: { id: m.id }, body: { password: 'other-pass-123', email: `${newName()}@example.org`, homeassistant_user_id: HA_ID(m.n) } }; } },
  { name: 'turn a member to SSO only', status: 200,
    call: () => ({ method: 'PATCH', path: USER, params: { id: account('member').id }, body: { sso_only: true } }) },
  { name: 'take the admin role away', status: 200,
    call: () => ({ method: 'PATCH', path: USER, params: { id: account('admin').id }, body: { system_admin: false } }) },
  { name: 'rename an administrator, the other fields sent back unchanged', status: 200,
    call: () => {
      const a = account('admin');
      return { method: 'PATCH', path: USER, params: { id: a.id }, body: {
        display_name: 'Renamed', username: a.username, system_admin: true, sso_only: false, password: '',
        homeassistant_user_id: '', email: ` ${a.email.toUpperCase()} `,
      } };
    } },
  { name: 'the contact of an administrator, the addresses sent back unchanged', status: 200,
    call: () => { const a = account('admin'); return { method: 'PUT', path: CONTACT, params: { id: a.contact }, body: { name: 'Renamed', email: a.email, emails: [{ label: 'home', value: `second-${a.email}` }] } }; } },
  { name: 'the email on the contact of a member', status: 200,
    call: () => { const m = account('member'); return { method: 'PUT', path: CONTACT, params: { id: m.contact }, body: { name: m.username, email: `${newName()}@example.org` } }; } },
  { name: 'the profile of a housekeeper', status: 200,
    call: () => { const m = housekeeper('member'); return { method: 'POST', path: WORKER, body: { id: m.worker, display_name: m.username, daily_rate: 1, email: `${newName()}@example.org` } }; } },
  { name: 'the profile of a housekeeper who is an administrator, the address unchanged', status: 200,
    call: () => { const a = housekeeper('admin'); return { method: 'POST', path: WORKER, body: { id: a.worker, display_name: 'Renamed', daily_rate: 1, email: a.email } }; } },
];

for (const way of OPEN) {
  test(`${way.name}: a token still may, over MCP as well`, async () => {
    let c = way.call();
    let before = state();
    const direct = await http(c.method, url(c.path, c.params), { headers: token, body: c.body });
    assert.equal(direct.status, way.status, JSON.stringify(direct.body));
    assert.notEqual(state(), before);
    c = way.call();
    before = state();
    const bridged = await mcp(token, c.method, c.path, c);
    assert.equal(bridged.failed, false, bridged.text);
    assert.notEqual(state(), before);
  });
}

test('the own profile of an administrator: the name goes with an unchanged address', async () => {
  db.prepare('UPDATE contacts SET email = ? WHERE family_user_id = ?').run('own@example.org', adminId);
  const res = await http('PATCH', PROFILE, { headers: token, body: { display_name: 'Admin renamed', email: 'own@example.org' } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(db.prepare('SELECT display_name FROM users WHERE id = ?').get(adminId).display_name, 'Admin renamed');
});

test('a wrong current password is no answer to a token either', async () => {
  const res = await http('PATCH', '/api/v1/auth/me/password', { headers: token, body: { current_password: 'not-the-password', new_password: 'fresh-pass-1234' } });
  assert.deepEqual({ status: res.status, body: res.body }, { status: 403, body: REFUSED });
});

test('the own password and SSO link of a member stay open to their token', async () => {
  const m = account('member');
  const headers = mintToken('yuvomi_admin_appoint_member_own', m.id);
  const changed = await http('PATCH', '/api/v1/auth/me/password', { headers, body: { current_password: 'stored-pass-123', new_password: 'fresh-pass-1234' } });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  db.prepare("UPDATE users SET oidc_sub = 'member-sub', oidc_provider = 'homeassistant' WHERE id = ?").run(m.id);
  const unlinked = await http('DELETE', '/api/v1/auth/oidc/link', { headers });
  assert.equal(unlinked.status, 200, JSON.stringify(unlinked.body));
});

test('the own email of a member stays open to their token', async () => {
  const m = account('member');
  const res = await http('PATCH', PROFILE, { headers: mintToken('yuvomi_admin_appoint_member', m.id), body: { email: `${newName()}@example.org` } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
});

test('the mail server: the form a token read goes back unchanged, one changed field does not', async () => {
  assert.equal((await http('PUT', EMAIL, { headers: browser, body: { host: 'mail.example.org', user: 'yuvomi', pass: 'stored-secret' } })).status, 200);
  const read = (await http('GET', EMAIL, { headers: token })).body.data;
  const form = { host: read.host, port: read.port, secure: read.secure, user: read.user, fromAddress: read.fromAddress, fromName: read.fromName, pass: '' };
  assert.equal((await http('PUT', EMAIL, { headers: token, body: form })).status, 200);
  for (const change of [{ host: 'x.example.org' }, { port: 2525 }, { secure: 'none' }, { user: 'x' }, { fromAddress: 'x@example.org' }, { fromName: 'x' }, { pass: 'x' }, { clearPassword: true }, { host: null }]) {
    const before = state();
    const res = await http('PUT', EMAIL, { headers: token, body: { ...form, ...change } });
    assert.deepEqual({ status: res.status, body: res.body }, { status: 403, body: REFUSED }, JSON.stringify(change));
    assert.equal(state(), before);
  }
  assert.equal((await http('PUT', EMAIL, { headers: browser, body: { clearPassword: true } })).status, 200);
  assert.equal((await http('PUT', EMAIL, { headers: token, body: { clearPassword: true } })).status, 200, 'no password is stored any more');
});

test('the target of the backups: the form a token read goes back unchanged, one changed field does not', async () => {
  const stored = { enabled: false, url: 'https://dav.invalid/files', username: 'dav', password: 'stored-secret', remotePath: '/family', keep: 3 };
  assert.equal((await http('PUT', WEBDAV, { headers: browser, body: stored })).status, 200);
  const read = (await http('GET', WEBDAV, { headers: token })).body.data;
  const form = { enabled: read.enabled, url: read.url, username: read.username, password: read.password, remotePath: read.remotePath, keep: read.keep };
  const before = state();
  assert.equal((await http('PUT', WEBDAV, { headers: token, body: form })).status, 200);
  assert.equal((await http('PUT', WEBDAV, { headers: token, body: { url: ' https://dav.invalid/files ', remotePath: '/family', password: '' } })).status, 200);
  assert.equal(state(), before);
  for (const change of [{ enabled: true }, { url: 'https://dav.invalid/other' }, { url: 'https://other.invalid' }, { url: null }, { username: 'x' }, { username: '' }, { password: 'x' }, { password: null }, { remotePath: '/x' }, { remotePath: null }, { keep: 1 }]) {
    const res = await http('PUT', WEBDAV, { headers: token, body: { ...form, ...change } });
    assert.deepEqual({ status: res.status, body: res.body }, { status: 403, body: REFUSED }, JSON.stringify(change));
    assert.equal(state(), before);
  }
});

test('the binding of an administrator: a token neither replaces nor removes it, and may send it back', async () => {
  const a = account('admin');
  assert.equal((await http('PATCH', url(USER, { id: a.id }), { headers: browser, body: { homeassistant_user_id: HA_ID(a.n) } })).status, 200);
  for (const value of ['', null, HA_ID(9000)]) {
    const res = await http('PATCH', url(USER, { id: a.id }), { headers: token, body: { homeassistant_user_id: value } });
    assert.deepEqual({ status: res.status, body: res.body }, { status: 403, body: REFUSED }, String(value));
  }
  assert.equal((await http('PATCH', url(USER, { id: a.id }), { headers: token, body: { homeassistant_user_id: HA_ID(a.n) } })).status, 200);
});

test('an account that becomes an administrator while its new password is hashed is asked as one', async () => {
  const m = account('member');
  // password.js reads crypto.argon2 at each call: the role changes in there,
  // behind the gates of the request and before its write.
  const real = crypto.argon2;
  let hashed = 0;
  /** @type {any} */ (crypto).argon2 = (/** @type {any[]} */ ...args) => {
    hashed += 1;
    db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(m.id);
    return /** @type {any} */ (real)(...args);
  };
  let res;
  try {
    res = await http('PATCH', url(USER, { id: m.id }), { headers: token, body: { password: 'other-pass-123' } });
  } finally {
    crypto.argon2 = real;
  }
  assert.equal(hashed, 1);
  assert.deepEqual({ status: res.status, body: res.body }, { status: 403, body: REFUSED });
  assert.equal(db.prepare('SELECT password_hash FROM users WHERE id = ?').get(m.id).password_hash, HASH);
});

test('a token stays a token beside a valid session cookie, and as X-API-Key', async () => {
  const both = { ...browser, ...token };
  const key = { 'X-API-Key': 'yuvomi_admin_appoint_full' };
  for (const headers of [both, key]) {
    for (const way of WAYS) {
      const c = way.call();
      const before = state();
      const res = await http(c.method, url(c.path, c.params), { headers, body: c.body });
      assert.deepEqual({ status: res.status, body: res.body }, { status: 403, body: REFUSED }, way.name);
      assert.equal(state(), before, way.name);
    }
  }
});

test('the second factor is set up in the browser: a token neither starts it nor turns it on', async () => {
  const refused = { error: 'Only a signed-in browser session can set up two-factor authentication.', code: 403, reason: 'browser_session_required' };
  const SETUP = '/api/v1/auth/2fa/setup';
  const ENABLE = '/api/v1/auth/2fa/enable';
  for (const role of /** @type {const} */ (['admin', 'member'])) {
    const person = account(role);
    const headers = mintToken(`yuvomi_admin_appoint_totp_${role}`, person.id);
    const signedIn = await http('POST', '/api/v1/auth/login', { body: { username: person.username, password: 'stored-pass-123' } });
    assert.equal(signedIn.status, 200);
    const session = { Cookie: cookieHeader(signedIn.headers.get('set-cookie')), 'X-CSRF-Token': signedIn.body.csrfToken };
    const factor = () => JSON.stringify(db.prepare('SELECT * FROM user_totp WHERE user_id = ?').all(person.id));

    const setup = await http('POST', SETUP, { headers });
    assert.deepEqual({ status: setup.status, body: setup.body }, { status: 403, body: refused }, role);
    assert.match((await mcp(headers, 'POST', SETUP, {})).text, /\[reason: browser_session_required\]/);
    assert.equal(factor(), '[]', 'a refused token stored a secret');

    const own = await http('POST', SETUP, { headers: session });
    assert.equal(own.status, 200, JSON.stringify(own.body));
    const body = { code: generateCode(own.body.data.secret) };
    const pending = factor();
    const enable = await http('POST', ENABLE, { headers, body });
    assert.deepEqual({ status: enable.status, body: enable.body }, { status: 403, body: refused }, role);
    assert.match((await mcp(headers, 'POST', ENABLE, { body })).text, /\[reason: browser_session_required\]/);
    assert.equal(factor(), pending, 'a refused token turned it on');
    assert.equal((await http('GET', '/api/v1/auth/me', { headers: session })).status, 200, 'the session of the owner goes on');
    assert.equal((await http('POST', ENABLE, { headers: session, body })).status, 200);
  }
});

test('the refusals before this one stay: a member, a scoped token and a signed-in device of an administrator', async () => {
  const device = await http('POST', '/api/v1/auth/devices', { headers: browser, body: { name: 'phone', platform: 'ios', device_id: 'admin-appoint-device' } });
  assert.equal(device.status, 201, JSON.stringify(device.body));
  const actors = {
    admin_required: mintToken('yuvomi_admin_appoint_of_member', account('member').id),
    device_credential: { Authorization: `Bearer ${device.body.credential}` },
    scope: mintToken('yuvomi_admin_appoint_scoped', adminId, ['housekeeping:write']),
  };
  for (const [reason, headers] of Object.entries(actors)) {
    for (const [method, path, body] of /** @type {const} */ ([
      ['GET', '/api/v1/backup/database-key', undefined],
      ['POST', '/api/v1/backup/restore', new Uint8Array([1])],
      ['PUT', EMAIL, { host: 'x' }],
    ])) {
      const res = await http(method, path, { headers, body });
      assert.equal(res.status, 403, `${reason} ${method} ${path}`);
      assert.equal(res.body.reason, reason === 'scope' ? undefined : reason, `${reason} ${method} ${path}`);
    }
  }
});

test('downloading a backup stays open to a token', async () => {
  assert.equal((await http('GET', '/api/v1/backup/database', { headers: token })).status, 200);
});

/**
 * An address book a token set up itself, and one run of the contact sync over it.
 * Only the fetch is replaced: merging and removing are the code of the server.
 */
let book = 0;
/** @returns {Promise<{ sync: (cards: string[]) => Promise<any>, account: number, url: string }>} */
async function tokenAddressBook() {
  book += 1;
  const url = `https://dav${book}.invalid/book/`;
  cardav._mockTestConnection(async () => ({ addressbooks: [{ url, displayName: 'Book' }] }));
  const added = await http('POST', '/api/v1/contacts/cardav/accounts', {
    headers: token, body: { name: `Book ${book}`, cardavUrl: `https://dav${book}.invalid/`, username: 'dav', password: 'dav-pass-123' },
  });
  cardav._mockTestConnection(null);
  assert.equal(added.status, 201, JSON.stringify(added.body));
  const id = db.prepare('SELECT id FROM carddav_accounts WHERE carddav_url LIKE ?').get(`https://dav${book}.invalid%`).id;
  return {
    account: id,
    url,
    sync: (cards) => cardav.syncAddressbook(id, url, { fetchVCards: async () => cards.map((data, i) => ({ url: `${url}${i}.vcf`, data })) }, { url }),
  };
}
/** @param {string} uid @param {string[]} lines */
const card = (uid, ...lines) => ['BEGIN:VCARD', 'VERSION:3.0', `UID:${uid}`, `FN:${uid}`, ...lines, 'END:VCARD'].join('\r\n');
/** @param {number} contact */
const addressesOf = (contact) => ({
  main: db.prepare('SELECT email FROM contacts WHERE id = ?').get(contact)?.email,
  more: db.prepare('SELECT value FROM contact_emails WHERE contact_id = ? ORDER BY value').all(contact).map((/** @type {any} */ r) => r.value),
});

test('the contact sync: an address book of a token changes no address of an administrator', async () => {
  const dav = await tokenAddressBook();
  const byMail = account('admin');
  const byPhone = account('admin');
  db.prepare("UPDATE contacts SET email = NULL, phone = '+49 30 5550101' WHERE id = ?").run(byPhone.contact);
  const before = [addressesOf(byMail.contact), addressesOf(byPhone.contact)];
  const cards = [
    card('by-mail', `EMAIL:new-main@example.net`, `EMAIL:${byMail.email}`, 'EMAIL:third@example.net'),
    card('by-phone', 'TEL:+49 30 5550101', 'EMAIL:taken-over@example.net'),
  ];
  // Twice: the first run links the card, the second one updates the linked contact.
  for (const run of [1, 2]) {
    const result = await dav.sync(cards);
    assert.equal(result.synced, 2, JSON.stringify(result));
    assert.deepEqual([addressesOf(byMail.contact), addressesOf(byPhone.contact)], before, `run ${run}`);
  }
  const linked = db.prepare('SELECT COUNT(*) AS n FROM contacts WHERE id IN (?, ?) AND carddav_account_id = ?').get(byMail.contact, byPhone.contact, dav.account).n;
  assert.equal(linked, 2, 'the cards never reached the contacts of the administrators');
});

const STAYS = card('stays', 'EMAIL:stays@example.net');
/**
 * A contact that came from the address book `dav` and belongs to an
 * administrator: the browser makes it a guest of the split expenses, and the
 * guest an administrator.
 * @param {Awaited<ReturnType<typeof tokenAddressBook>>} dav
 */
async function administratorFromBook(dav) {
  const uid = `person-${book}`;
  const own = card(uid, `EMAIL:${uid}@example.net`, `EMAIL:second-${uid}@example.net`);
  await dav.sync([own, STAYS]);
  const contact = db.prepare('SELECT id FROM contacts WHERE carddav_uid = ? AND carddav_account_id = ?').get(uid, dav.account).id;
  const group = await http('POST', '/api/v1/split-expenses/groups', { headers: browser, body: { name: 'Trip' } });
  assert.equal(group.status, 201, JSON.stringify(group.body));
  const guest = await http('POST', `/api/v1/split-expenses/groups/${group.body.data.id}/members`, { headers: browser, body: { contact_id: contact } });
  assert.equal(guest.status, 201, JSON.stringify(guest.body));
  const raised = await http('PATCH', `${USERS}/${guest.body.data.user_id}`, { headers: browser, body: { system_admin: true } });
  assert.equal(raised.status, 200, JSON.stringify(raised.body));
  const read = () => ({
    ...addressesOf(contact),
    role: db.prepare('SELECT u.role FROM users u JOIN contacts c ON c.family_user_id = u.id WHERE c.id = ?').get(contact)?.role,
  });
  const before = read();
  assert.deepEqual(before, { main: `${uid}@example.net`, more: [`${uid}@example.net`, `second-${uid}@example.net`], role: 'admin' });
  return { contact, uid, before, read };
}

test('the contact sync: a card that is gone leaves the contact of an administrator, an unlinked one goes', async () => {
  const dav = await tokenAddressBook();
  const person = await administratorFromBook(dav);
  await dav.sync([STAYS, card('unlinked', 'EMAIL:unlinked@example.net')]);
  assert.deepEqual(person.read(), person.before);
  const unlinked = () => db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE email = 'unlinked@example.net'").get().n;
  assert.equal(unlinked(), 1);
  await dav.sync([STAYS]);
  assert.equal(unlinked(), 0);
});

test('the contact sync: switching the address book off or removing its account leaves the contact of an administrator', async () => {
  const dav = await tokenAddressBook();
  const person = await administratorFromBook(dav);
  const selection = db.prepare('SELECT id FROM carddav_addressbook_selection WHERE account_id = ?').get(dav.account).id;
  const off = await http('PUT', `/api/v1/contacts/cardav/addressbooks/${selection}`, { headers: token, body: { enabled: false } });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  await dav.sync([STAYS]);
  assert.deepEqual(person.read(), person.before, 'switched off');
  const gone = await http('DELETE', `/api/v1/contacts/cardav/accounts/${dav.account}`, { headers: token });
  assert.ok(gone.status < 300, JSON.stringify(gone.body));
  assert.deepEqual(person.read(), person.before, 'account removed');

  // The next address book finds the contact again by its address and brings other ones.
  const next = await tokenAddressBook();
  const other = card('other', 'EMAIL:foreign@example.net', `EMAIL:${person.uid}@example.net`);
  await next.sync([other, STAYS]);
  await next.sync([other, STAYS]);
  assert.equal(db.prepare('SELECT carddav_account_id FROM contacts WHERE id = ?').get(person.contact).carddav_account_id, next.account);
  assert.deepEqual(person.read(), person.before, 'merged with the card of another address book');
  await next.sync([STAYS]);
  assert.deepEqual(person.read(), person.before, 'and that card is gone');
});

test('contacts: a token neither links a contact to an account nor removes the one of an administrator', async () => {
  const admin = account('admin');
  const before = state();
  const made = await http('POST', '/api/v1/contacts', { headers: token, body: { name: 'Second card', email: 'second-card@example.net', family_user_id: admin.id } });
  if (made.status === 201) {
    assert.equal(db.prepare('SELECT family_user_id FROM contacts WHERE id = ?').get(made.body.data.id).family_user_id, null);
    db.prepare('DELETE FROM contacts WHERE id = ?').run(made.body.data.id);
  } else assert.equal(made.status, 400, JSON.stringify(made.body));
  const one = await http('DELETE', `/api/v1/contacts/${admin.contact}`, { headers: token });
  assert.equal(one.status, 403, JSON.stringify(one.body));
  const many = await http('DELETE', '/api/v1/contacts', { headers: token, body: { ids: [admin.contact] } });
  assert.deepEqual(many.body, { data: { deleted: 0, kept: [admin.contact] } });
  assert.equal(state(), before);
});
