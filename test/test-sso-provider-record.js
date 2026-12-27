/**
 * Test: which provider an SSO link belongs to
 *
 * An account is found by the identifier of the person at the provider
 * (`oidc_sub`). That identifier is only meant for the provider that gave it, so
 * the account carries both (`oidc_provider`). The cases hold what a sign-in does
 * with that record:
 *
 *   - an account without a provider takes the one of its next sign-in
 *   - OIDC_PREVIOUS_ISSUER moves an account to the new address, one sign-in each
 *   - any other difference is reported with the account id and still signs in
 *   - a slash at the end of an address makes no difference
 *   - at the start one line names how many accounts carry another address
 *
 * The real server for the start line, the functions behind the facade otherwise.
 * Run: npm run test:sso-provider-record
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { freshTestDbPath } from './tmp-db.js';
import { startTestServer } from './server-ready.js';

const NOW = 'https://idp.example/new/';
const BEFORE = 'https://idp.example/old/';
delete process.env.OIDC_PREVIOUS_ISSUER;
delete process.env.OIDC_ALLOW_SIGNUP;

/** @type {string[]} */
const lines = [];
const collect = (/** @type {unknown[]} */ ...parts) => { lines.push(parts.join(' ')); };
mock.method(console, 'warn', collect);
mock.method(console, 'info', collect);
const taken = () => lines.splice(0).join('\n');

// The accounts exist before the server starts: its start line counts them.
const dbPath = freshTestDbPath('sso-provider-record-start');
process.env.DB_ENCRYPTION_AUTO_KEY = 'false';
const db = (await import('../server/db.js')).get();
/** @param {string} name @param {string | null} provider @param {string | null} [deactivated] */
function account(name, provider, deactivated = null) {
  return Number(db.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role, oidc_sub, oidc_provider, deactivated_at)
    VALUES (?, ?, '$oidc$', '#007AFF', 'member', ?, ?, ?)
  `).run(name, name, `sub-${name}`, provider, deactivated).lastInsertRowid);
}
const providerOf = (/** @type {number} */ id) => /** @type {any} */ (db.prepare('SELECT oidc_provider AS p FROM users WHERE id = ?').get(id)).p;
account('start-old', BEFORE);
account('start-other', 'https://elsewhere.example/');
account('start-now', 'https://idp.example/new');
account('start-none', null);
account('start-ha', 'homeassistant');
account('start-former', BEFORE, '2026-01-01T00:00:00Z');

await startTestServer({
  name: 'sso-provider-record',
  env: {
    DB_PATH: dbPath,
    SESSION_SECRET: 'sso-provider-record-secret-sso-provider-record',
    OIDC_ISSUER: NOW,
    OIDC_CLIENT_ID: 'yuvomi',
    OIDC_CLIENT_SECRET: 'shh',
    OIDC_REDIRECT_URI: 'http://127.0.0.1/api/v1/auth/oidc/callback',
  },
});
const startLines = taken();
const { findOrCreateOidcUser, linkOidcAccount } = await import('../server/auth.js');
const { ssoProviderNotice } = await import('../server/auth/sso-provider.ts');

const signIn = (/** @type {string} */ name, iss = NOW) => /** @type {any} */ (findOrCreateOidcUser(db, { sub: `sub-${name}`, iss }));
/** @param {Record<string, string>} values @param {() => void} run */
function withEnv(values, run) {
  const before = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  try { run(); } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

test('the start line counts the active accounts of another provider address', () => {
  const line = startLines.split('\n').find((entry) => entry.includes('OIDC_PREVIOUS_ISSUER')) ?? '';
  assert.match(line, /\b2 accounts\b/, startLines);
  assert.ok(line.includes('https://elsewhere.example/'), line);
});

test('with the variable set the line counts what is still to move, and is gone afterwards', () => {
  withEnv({ OIDC_PREVIOUS_ISSUER: BEFORE }, () => {
    const lines = ssoProviderNotice(db);
    assert.equal(lines.length, 2, lines.join('\n'));
    assert.match(lines[0], /\b1 account\b/);
    assert.ok(lines[0].includes('https://elsewhere.example/') && !lines[0].includes(BEFORE), lines[0]);
    assert.match(lines[1], /\b1 account\b.*OIDC_PREVIOUS_ISSUER/);
  });
});

test('no line where the configured address is not the one the provider signs with', () => {
  for (const issuer of ['https://idp.example/new/.well-known/openid-configuration', 'https://login.microsoftonline.com/common/v2.0']) {
    withEnv({ OIDC_ISSUER: issuer }, () => assert.deepEqual(ssoProviderNotice(db), [], issuer));
  }
  withEnv({ OIDC_CLIENT_SECRET: '' }, () => assert.deepEqual(ssoProviderNotice(db), [], 'SSO is off'));
});

test('an account without a provider takes the one of its next sign-in', () => {
  for (const empty of [null, '']) {
    const name = `none-${empty === null ? 'null' : 'empty'}`;
    const id = account(name, empty);
    taken();
    const user = signIn(name);
    assert.deepEqual([user.id, user.oidc_provider, providerOf(id)], [id, NOW, NOW]);
    assert.equal(taken(), '');
  }
});

test('an account that may not sign in is not changed', () => {
  const id = account('former', null, '2026-01-01T00:00:00Z');
  assert.equal(signIn('former').id, id);
  assert.equal(providerOf(id), null);
});

test('another provider signs in as before and is reported with the account id', () => {
  const id = account('moved', BEFORE);
  taken();
  assert.equal(signIn('moved').id, id);
  assert.equal(providerOf(id), BEFORE, 'the record stays');
  const line = taken();
  assert.match(line, new RegExp(`user ${id}\\b`));
  assert.ok(line.includes(BEFORE) && line.includes(NOW) && line.includes('OIDC_PREVIOUS_ISSUER'), line);
  assert.doesNotMatch(line, /sub-moved/);
});

test('OIDC_PREVIOUS_ISSUER moves the account of that address, and no other', () => {
  const moved = account('previous', BEFORE);
  const other = account('previous-other', 'https://elsewhere.example/');
  withEnv({ OIDC_PREVIOUS_ISSUER: ' https://idp.example/old ' }, () => {
    taken();
    assert.equal(signIn('previous').oidc_provider, NOW);
    assert.equal(providerOf(moved), NOW);
    signIn('previous-other');
    const empty = account('previous-none', null);
    signIn('previous-none');
    assert.equal(providerOf(empty), NOW, 'an empty one is bound with the variable set as well');
    assert.equal(providerOf(other), 'https://elsewhere.example/');
    assert.match(taken(), new RegExp(`user ${other}\\b`));
  });
  signIn('previous');
  assert.equal(taken(), '', 'nothing to report once it has moved');
});

test('a slash at the end makes no difference, capital letters in the path do', () => {
  const slash = account('slash', 'https://idp.example/new');
  const path = account('path', 'https://idp.example/NEW/');
  taken();
  signIn('slash');
  assert.equal(taken(), '');
  assert.equal(providerOf(slash), 'https://idp.example/new', 'nothing is written for it');
  signIn('path');
  assert.match(taken(), new RegExp(`user ${path}\\b`));
});

test('linking the same account again follows the same rule', () => {
  const id = account('link', null);
  assert.deepEqual(linkOidcAccount(db, id, { sub: 'sub-link', iss: NOW }), { ok: true });
  assert.equal(providerOf(id), NOW);
});
