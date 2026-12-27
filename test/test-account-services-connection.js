/**
 * Test: the account services use the connection their caller hands in (strand 4S, S1a)
 * Purpose: a restore swaps the connection behind db.get() (handle.setDb in
 *          server/db.js). The account services (display accounts, display
 *          acting, household members, member email, invites, password reset)
 *          used to fall back to db.get() when a caller passed no connection,
 *          and the invite and reset factories read it again on every call.
 *          Both are late bindings that S-E3 retires: the entry (route,
 *          middleware, job) reads the connection once and every service takes
 *          it as its first parameter. This suite counts the calls to db.get()
 *          while each service runs with a connection handed in: none. The two
 *          factories are built once and then serve two different
 *          connections; each write lands in the connection of its call.
 * Run: npm run test:account-services-connection
 */
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { openSchemaDb } from './helpers/schema-db.js';

const DB_URL = new URL('../server/db.js', import.meta.url).href;
const realDb = await import(DB_URL);

let reads = 0;
mock.module(DB_URL, {
  namedExports: {
    ...realDb,
    get: () => {
      reads += 1;
      return realDb.get();
    },
  },
});

const displayAccounts = await import('../server/services/display-accounts.js');
const { displayActingPerson } = await import('../server/services/display-acting.js');
const members = await import('../server/services/household-members.js');
const memberEmailService = await import('../server/services/member-email.js');
const { createInviteService } = await import('../server/services/invites.js');
const { createPasswordResetService } = await import('../server/services/password-reset.js');

const db = realDb.get();

/**
 * The value of `call` and the calls to db.get() while it ran.
 * @template T
 * @param {() => T} call
 * @returns {{ value: T, reads: number }}
 */
function measured(call) {
  reads = 0;
  const value = call();
  return { value, reads };
}

/** @param {string} username @param {string} [role] */
function seedUser(username, role = 'member') {
  return Number(db.prepare(`
    INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, 'x', ?)
  `).run(username, username, role).lastInsertRowid);
}

const admin = seedUser('admin', 'admin');
const member = seedUser('member');
db.prepare(`
  INSERT INTO contacts (name, email, family_user_id) VALUES ('member', 'member@example.test', ?)
`).run(member);
const display = seedUser('wall');
db.prepare('INSERT INTO display_accounts (user_id, created_by) VALUES (?, ?)').run(display, admin);

test('household-member questions take the connection first and never read db.get()', () => {
  const active = measured(() => members.isActiveAccount(db, member));
  assert.equal(active.value, true);
  assert.equal(active.reads, 0);

  const isMember = measured(() => members.isHouseholdMember(db, member));
  assert.equal(isMember.value, true);
  assert.equal(isMember.reads, 0);

  const order = measured(() => members.listMemberOrder(db));
  assert.deepEqual(order.value.map((row) => row.id).sort(), [admin, member].sort());
  assert.equal(order.reads, 0);

  const problem = measured(() => members.memberOrderProblem(db, [admin, member]));
  assert.equal(problem.value, null);
  assert.equal(problem.reads, 0);

  const strangers = measured(() => members.newNonMembers(db, [member, display]));
  assert.deepEqual(strangers.value, [display]);
  assert.equal(strangers.reads, 0);

  const write = measured(() => members.writeMemberOrder(db, [member, admin]));
  assert.equal(write.reads, 0);
  assert.equal(db.prepare('SELECT sort_order FROM users WHERE id = ?').get(member).sort_order, 1);
});

test('member email lookups take the connection first and never read db.get()', () => {
  const email = measured(() => memberEmailService.memberEmail(db, member));
  assert.equal(email.value, 'member@example.test');
  assert.equal(email.reads, 0);

  const all = measured(() => memberEmailService.listHouseholdMembers(db));
  assert.ok(all.value.some((row) => row.id === member));
  assert.equal(all.reads, 0);

  const emailable = measured(() => memberEmailService.listEmailableMembers(db));
  assert.deepEqual(emailable.value.map((row) => row.id), [member]);
  assert.equal(emailable.reads, 0);
});

test('display accounts take the connection first and never read db.get()', () => {
  const isDisplay = measured(() => displayAccounts.isDisplayAccount(db, display));
  assert.equal(isDisplay.value, true);
  assert.equal(isDisplay.reads, 0);

  const issued = measured(() => displayAccounts.issuePairingCode(db, display, admin));
  assert.equal(typeof issued.value.code, 'string');
  assert.equal(issued.reads, 0);

  const redeemed = measured(() => displayAccounts.redeemPairingCode(db, issued.value.code, { label: 'Hall' }));
  assert.equal(redeemed.value?.userId, display);
  assert.equal(redeemed.reads, 0);
  const { token, deviceId } = /** @type {{ token: string, deviceId: number }} */ (redeemed.value);

  const authenticated = measured(() => displayAccounts.authenticateDisplayDevice(db, token));
  assert.equal(authenticated.value?.deviceId, deviceId);
  assert.equal(authenticated.reads, 0);

  const refreshed = measured(() => displayAccounts.markDisplayCookieRefreshed(db, deviceId));
  assert.equal(refreshed.reads, 0);

  const listed = measured(() => displayAccounts.listDisplayDevices(db, display));
  assert.deepEqual(listed.value.map((row) => row.id), [deviceId]);
  assert.equal(listed.reads, 0);

  const revoked = measured(() => displayAccounts.revokeDisplayDevice(db, deviceId));
  assert.equal(revoked.value, true);
  assert.equal(revoked.reads, 0);

  const removed = measured(() => displayAccounts.removeRevokedDisplayDevice(db, deviceId));
  assert.equal(removed.value, true);
  assert.equal(removed.reads, 0);
});

test('display acting takes the connection first and never reads db.get()', () => {
  const req = { authMethod: 'display', authUserId: display };
  const acting = measured(() => displayActingPerson(db, req, member, 'tasks'));
  assert.notEqual(acting.value.status, 400, 'the member is a household member');
  assert.equal(acting.reads, 0);
});

test('the invite service is built once and writes to the connection of each call', () => {
  const other = openSchemaDb();
  const otherAdmin = Number(other.prepare(`
    INSERT INTO users (username, display_name, password_hash, role) VALUES ('there-admin', 'There', 'x', 'admin')
  `).run().lastInsertRowid);
  const service = createInviteService({ now: () => Date.parse('2026-12-01T12:00:00Z') });

  const here = measured(() => service.createInvite(db, { username: 'here', createdBy: admin }));
  const there = measured(() => service.createInvite(other, { username: 'there', createdBy: otherAdmin }));
  assert.equal(here.reads + there.reads, 0);

  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM invites WHERE username = 'here'").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM invites WHERE username = 'there'").get().n, 0);
  assert.equal(/** @type {any} */ (other.prepare("SELECT COUNT(*) AS n FROM invites WHERE username = 'there'").get()).n, 1);

  const verified = measured(() => service.verifyToken(other, there.value.token));
  assert.equal(verified.value?.username, 'there');
  assert.equal(service.verifyToken(db, there.value.token), null, 'the token lives only in its own connection');
  assert.equal(verified.reads, 0);

  const rest = measured(() => {
    service.listOpen(db);
    service.revoke(db, here.value.id);
    service.markAccepted(other, there.value.token, null);
    service.cleanupExpired(db);
  });
  assert.equal(rest.reads, 0);
  other.close();
});

test('the password reset service is built once and writes to the connection of each call', () => {
  const other = openSchemaDb();
  const otherUser = Number(other.prepare(`
    INSERT INTO users (username, display_name, password_hash, role) VALUES ('elsewhere', 'Elsewhere', 'x', 'member')
  `).run().lastInsertRowid);
  const service = createPasswordResetService();

  const here = measured(() => service.createToken(db, member));
  const there = measured(() => service.createToken(other, otherUser));
  assert.equal(here.reads + there.reads, 0);

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ?').get(member).n, 1);
  assert.equal(/** @type {any} */ (other.prepare('SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ?').get(otherUser)).n, 1);

  const verified = measured(() => service.verifyToken(other, there.value.token));
  assert.equal(verified.value, otherUser);
  assert.equal(service.verifyToken(db, there.value.token), null, 'the token lives only in its own connection');
  assert.equal(verified.reads, 0);

  const rest = measured(() => {
    service.redeemToken(db, here.value.token);
    service.consumeToken(other, there.value.token);
    service.cleanupExpired(db);
  });
  assert.equal(rest.reads, 0);
  other.close();
});
