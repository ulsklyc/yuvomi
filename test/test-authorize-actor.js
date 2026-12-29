/**
 * Test: the actor (phase 2, section B1) - server/authorize/
 *
 * Purpose: ONE place builds the actor every permission question starts from.
 *          Held here through the module's interface (server/authorize/index.ts),
 *          against real SQLite with every migration:
 *            1. `kind` is the narrowest kind that applies, one test per line of
 *               the order in kindOf() (server/authorize/actor.ts): display cookie,
 *               display account, guest (or failed guest lookup), failed display
 *               lookup, token, session. Both lookups always run, except for the
 *               display cookie, which needs neither.
 *            2. A failed lookup counts as the narrower kind (guest, display).
 *            3. A missing user id, or a request requireAuth never saw, reads as
 *               `display` without a query: the one kind that keeps both of today's
 *               callers as they were (the /api/v1 guest gate: not a guest; /mcp:
 *               every tool closed).
 *            4. A device token of an admin is a member, as requireAuth decides;
 *               the marker `authActsAsMember` alone does the same (#4174), and with
 *               it rights that cannot be read close every module (#4197).
 *            5. `actorFromRequest` builds once per request; a second call runs no
 *               query and returns the same object.
 *            6. `actorForUser` is `null` for an unknown account and classifies
 *               display and guest like kindOf(): a guest receives from no
 *               module, a display only from its scope card (narrowed by its
 *               matrix rights), a failed lookup closes; `mayReceiveFeed` gives
 *               a display no feed.
 *            7. `householdAudience` is the actor without an account.
 *            8. server/authorize/ never loads server/db.js, which opens a database
 *               on import - checked in a child process, for the module itself and
 *               for server/openapi.js, which reaches it through
 *               services/reminder-origins.js. Since C1 the same for
 *               server/middleware/require-admin.js, which asks authorize():
 *               no database and no SESSION_SECRET (server/auth.js) on import.
 *
 * Run: npm run test:authorize-actor
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempDir } from './tmp-dir.js';

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = 'authorize-actor-test-secret-32chars!';
process.env.LOG_LEVEL = 'error';

// server/db.js opens `:memory:` on import and runs every migration on it, on the
// production driver; the actor reads through that same connection.
const { get } = await import('../server/db.js');
const authorizeApi = await import('../server/authorize/index.ts');
const {
  actorFromRequest, actorForUser, authorize, deniedModules, hiddenModulesFor, householdAudience, mayReadModule, mayWriteModule,
  MODULE_ACCESS_DENIED, moduleAccessVerdict, PERMISSION_MODULES, requestAsOfNow, requestHasCapability, resolveRequestModuleAccess, userForRequest,
} = authorizeApi;
const { requireAuth } = await import('../server/auth.js');
const { requireAppointForAdmin } = await import('../server/middleware/require-admin.js');
const { contactActorFromRequest } = await import('../server/services/contact-identity.js');
const { listToolDefinitions, TOOL_DEFINITIONS } = await import('../server/mcp/tools.js');
/** The tools without a scope: what they reach is asked at the gates of /api/v1. */
const BRIDGE = new Set(['list_api_operations', 'get_api_operation', 'read_api_operation', 'call_api_operation']);

const db = get();
test.after(() => db.close());

let seq = 0;
/** @param {string} role @param {string} [familyRole] @returns {number} */
function seedUser(role, familyRole = 'other') {
  return Number(db.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role, family_role)
    VALUES (?, ?, 'hash', '#007AFF', ?, ?)
  `).run(`user-${++seq}`, `User ${seq}`, role, familyRole).lastInsertRowid);
}

const ADMIN = seedUser('admin', 'parent');
const MEMBER = seedUser('member', 'parent');
const KID = seedUser('member', 'child');
const GUEST = seedUser('member');
const DISPLAY = seedUser('member');
const BOTH = seedUser('member'); // guest row AND display row: a guest, unresolved

const groupId = db.prepare('INSERT INTO expense_groups (name, created_by) VALUES (?, ?)').run('Trip', ADMIN).lastInsertRowid;
for (const id of [GUEST, BOTH]) {
  db.prepare('INSERT INTO split_expense_guest_users (user_id, group_id, created_by) VALUES (?, ?, ?)').run(id, groupId, ADMIN);
}
for (const id of [DISPLAY, BOTH]) {
  db.prepare('INSERT INTO display_accounts (user_id, created_by) VALUES (?, ?)').run(id, ADMIN);
}
db.prepare(`
  INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
  VALUES ('user', ?, 'module', 'tasks', 'none')
`).run(String(KID));

/**
 * The fields requireAuth sets, as each of its branches sets them.
 * @typedef {{ authMethod?: string, authUserId?: number|null, authRole?: string, authScopes?: string[]|null,
 *   authDeviceId?: number|null, authActsAsMember?: boolean, sessionModuleAccess?: Record<string, 'none'|'read'>|null,
 *   headers?: Record<string, string> }} Req
 */
/**
 * What the end of requireAuth does: resolve the module rights and hand the
 * connection to server/authorize/ (applyRoleModuleAccess in server/auth.js).
 * @param {Req} req @returns {Req}
 */
function authed(req) {
  req.sessionModuleAccess = resolveRequestModuleAccess(db, req);
  return req;
}
/** @param {number|null} userId @param {string} [role] @returns {Req} */
function sessionReq(userId, role = 'member') {
  return authed({ authMethod: 'session', authUserId: userId, authRole: role, authScopes: null });
}
/** @param {number|null} userId @param {string} [role] @returns {Req} */
function tokenReq(userId, role = 'member') {
  return authed({ authMethod: 'api_token', authUserId: userId, authRole: role, authScopes: null, authDeviceId: null });
}
/** @param {number} userId @returns {Req} */
function displayReq(userId) {
  return authed({ authMethod: 'display', authUserId: userId, authRole: 'member', authScopes: ['tasks:read'] });
}

/**
 * Counts the statements run on the test database while `fn` runs.
 * @template T
 * @param {() => T} fn
 * @returns {{ result: T, queries: string[] }}
 */
function countQueries(fn) {
  const original = db.prepare;
  /** @type {string[]} */
  const seen = [];
  db.prepare = function prepare(/** @type {string} */ sql) {
    seen.push(sql);
    return original.call(this, sql);
  };
  try {
    return { result: fn(), queries: seen };
  } finally {
    db.prepare = original;
  }
}

/**
 * Runs `fn` while `table` is renamed away, so a lookup on it throws.
 * @template T
 * @param {string} table
 * @param {() => T} fn
 * @returns {T}
 */
function withTableMissing(table, fn) {
  db.exec(`ALTER TABLE ${table} RENAME TO ${table}_away`);
  try {
    return fn();
  } finally {
    db.exec(`ALTER TABLE ${table}_away RENAME TO ${table}`);
  }
}

// --------------------------------------------------------------------------
// The order of `kind`
// --------------------------------------------------------------------------

test('kind: the guest lookup runs first, also for the display cookie; the display lookup never for it', () => {
  for (const id of [DISPLAY, GUEST, MEMBER]) {
    const req = displayReq(id);
    const { queries } = countQueries(() => actorFromRequest(req));
    assert.equal(queries.length, 1, `cookie, user ${id}`);
    assert.match(queries[0], /split_expense_guest_users/);
  }
  for (const id of [GUEST, MEMBER, DISPLAY, BOTH]) {
    const req = sessionReq(id);
    const { queries } = countQueries(() => actorFromRequest(req));
    assert.equal(queries.length, 2, `session, user ${id}`);
    assert.match(queries[0], /split_expense_guest_users/);
    assert.match(queries[1], /display_accounts/);
  }
});

test('kind: guest, display cookie, display account, token, session', () => {
  /** @param {Req} req */
  const of = (req) => { const a = actorFromRequest(req); return `${a.kind}${a.unresolved ? '/unresolved' : ''}`; };
  assert.equal(of(sessionReq(GUEST)), 'guest');
  assert.equal(of(tokenReq(GUEST)), 'guest');
  assert.equal(of(displayReq(GUEST)), 'guest/unresolved', 'a guest behind the display cookie contradicts itself');
  assert.equal(of(tokenReq(BOTH)), 'guest/unresolved', 'a guest with a display row contradicts itself');
  assert.equal(of(displayReq(DISPLAY)), 'display');
  assert.equal(of(displayReq(MEMBER)), 'display');
  assert.equal(of(tokenReq(DISPLAY)), 'display');
  assert.equal(of(sessionReq(DISPLAY)), 'display');
  assert.equal(of(tokenReq(MEMBER)), 'token');
  assert.equal(of(sessionReq(MEMBER)), 'session');
  assert.equal(of(sessionReq(ADMIN, 'admin')), 'session');
  assert.equal(of(tokenReq(ADMIN, 'admin')), 'token');
});

test('a missing user id reads as a display, unresolved, without a query', () => {
  const req = tokenReq(null);
  const { result, queries } = countQueries(() => actorFromRequest(req));
  assert.equal(result.kind, 'display');
  assert.equal(result.unresolved, true);
  assert.equal(result.userId, null);
  assert.equal(queries.length, 0);
});

test('a request requireAuth never saw reads as a display, unresolved, without a query', () => {
  /** @type {Req} */
  const req = { authMethod: 'api_token', authUserId: MEMBER, authRole: 'member', authScopes: null };
  const { result, queries } = countQueries(() => actorFromRequest(req));
  assert.equal(result.kind, 'display');
  assert.equal(result.unresolved, true);
  assert.equal(queries.length, 0);
});

// --------------------------------------------------------------------------
// Every combination against the two old rules
// --------------------------------------------------------------------------

/*
 * THE TWO ANSWERS BEFORE B1, written out as they were decided, not derived from
 * the new code:
 *   - the /api/v1 guest gate (server/index.js) closed exactly when the guest
 *     lookup said yes or failed (isSplitGuestAccount), whatever the display side,
 *     also for the display cookie; no account id: open.
 *   - /mcp (server/mcp/server.js) closed every tool for the display cookie, a
 *     display lookup that said yes or failed, or no account id; otherwise it
 *     closed the core tools for a guest lookup that said yes or failed.
 */
/** @typedef {'yes'|'no'|'failed'} Lookup */
/** @param {{ guest: Lookup, display: Lookup, cookie: boolean, noUser?: boolean }} c */
function oldGateClosed({ guest, noUser }) {
  return !noUser && guest !== 'no';
}
/** @param {{ guest: Lookup, display: Lookup, cookie: boolean, noUser?: boolean }} c */
function oldMcp({ guest, display, cookie, noUser }) {
  if (cookie || display !== 'no' || noUser) return 'all_closed';
  return guest !== 'no' ? 'core_closed' : 'open';
}

/** What the new code answers, through the real gate predicate and the real toolAllowed. */
/** @param {ReturnType<typeof actorFromRequest>} actor */
function newGateClosed(actor) { return actor.kind === 'guest'; }
/** @param {ReturnType<typeof actorFromRequest>} actor */
function newMcp(actor) {
  const names = listToolDefinitions(actor).map((/** @type {{ name: string }} */ t) => t.name);
  const bridge = names.includes('call_api_operation');
  const core = names.includes('list_tasks');
  if (!bridge && !core) return 'all_closed';
  if (bridge && !core) return 'core_closed';
  if (bridge && core) return 'open';
  return 'core_only';
}

/**
 * The differences that are allowed, by name. Every other difference fails.
 *   a. guest lookup failed, display lookup no: /mcp left the bridge open (as for a
 *      guest), now every tool is closed - narrower, and the bridge would be refused
 *      at the guest gate anyway.
 */
/** @param {{ guest: Lookup, display: Lookup, cookie: boolean }} c @param {string} where */
function allowedDifference(c, where) {
  if (where === 'mcp' && c.guest === 'failed' && c.display === 'no' && !c.cookie) return 'a';
  return null;
}

/** Account for a guest/display state: a row exists exactly when the state is `yes`. */
/** @param {Lookup} guest @param {Lookup} display */
function accountFor(guest, display) {
  if (guest === 'yes') return display === 'yes' ? BOTH : GUEST;
  return display === 'yes' ? DISPLAY : MEMBER;
}

/**
 * Runs `fn` with the lookups that should fail made to fail, by renaming the table
 * away - the real query fails, nothing under test is replaced.
 * @template T @param {Lookup} guest @param {Lookup} display @param {() => T} fn @returns {T}
 */
function withLookups(guest, display, fn) {
  const inner = display === 'failed' ? () => withTableMissing('display_accounts', fn) : fn;
  return guest === 'failed' ? withTableMissing('split_expense_guest_users', inner) : inner();
}

test('every combination gives the old gate answer and the old /mcp answer, apart from the named differences', () => {
  /** @type {string[]} */
  const wrong = [];
  /** @type {string[]} */
  const allowed = [];
  /** @type {Lookup[]} */
  const states = ['yes', 'no', 'failed'];
  for (const guest of states) {
    for (const display of states) {
      for (const method of ['display', 'api_token', 'session']) {
        const cookie = method === 'display';
        const userId = accountFor(guest, display);
        const req = authed({ authMethod: method, authUserId: userId, authRole: 'member', authScopes: null, authDeviceId: null });
        const actor = withLookups(guest, display, () => actorFromRequest(req));
        const c = { guest, display, cookie };
        const label = `guest ${guest}, display ${display}, ${method}`;
        const checks = /** @type {const} */ ([
          ['gate', oldGateClosed(c), newGateClosed(actor)],
          ['mcp', oldMcp(c), newMcp(actor)],
        ]);
        for (const [where, before, after] of checks) {
          if (before === after) continue;
          const name = allowedDifference(c, where);
          (name ? allowed : wrong).push(`${label}: ${where} ${before} -> ${after}${name ? ` (${name})` : ''}`);
        }
      }
    }
  }
  // No account id: the old rules answer without any lookup.
  const noUser = actorFromRequest(tokenReq(null));
  const c = { guest: /** @type {Lookup} */ ('no'), display: /** @type {Lookup} */ ('no'), cookie: false, noUser: true };
  if (oldGateClosed(c) !== newGateClosed(noUser)) wrong.push(`no user id: gate ${oldGateClosed(c)} -> ${newGateClosed(noUser)}`);
  if (oldMcp(c) !== newMcp(noUser)) wrong.push(`no user id: mcp ${oldMcp(c)} -> ${newMcp(noUser)}`);
  assert.deepEqual(wrong, []);
  assert.deepEqual(allowed, [
    'guest failed, display no, api_token: mcp core_closed -> all_closed (a)',
    'guest failed, display no, session: mcp core_closed -> all_closed (a)',
  ]);
});

test('a request requireAuth never saw: every tool closed, and the gate cannot see a guest (difference c)', () => {
  // Not reachable in the running server: the guest gate and /mcp both sit behind
  // requireAuth. Without its entry no lookup can run; /mcp closes, the gate
  // stays open even for a guest. actorFromRequest logs it as an error.
  for (const id of [MEMBER, GUEST]) {
    /** @type {Req} */
    const req = { authMethod: 'api_token', authUserId: id, authRole: 'member', authScopes: null };
    const actor = actorFromRequest(req);
    assert.equal(newMcp(actor), 'all_closed');
    assert.equal(newGateClosed(actor), false);
  }
});

// --------------------------------------------------------------------------
// The fields
// --------------------------------------------------------------------------

test('the fields come from what requireAuth set', () => {
  const req = authed({ authMethod: 'api_token', authUserId: KID, authRole: 'member', authScopes: ['tasks:read'], authDeviceId: null });
  const actor = actorFromRequest(req);
  assert.deepEqual({ ...actor }, {
    kind: 'token',
    userId: KID,
    role: 'member',
    familyRole: 'child',
    scopes: ['tasks:read'],
    moduleAccess: { tasks: 'none' },
    deviceId: null,
    unresolved: false,
  });
  assert.ok(Object.isFrozen(actor));
});

test('a device token of an admin is a member, through the real requireAuth', () => {
  const credential = crypto.randomBytes(24).toString('hex');
  const tokenId = Number(db.prepare(`
    INSERT INTO api_tokens (name, token_hash, token_prefix, created_by, subject_user_id, kind, platform, device_id)
    VALUES ('phone', ?, ?, ?, ?, 'device', 'ios', 'device-1')
  `).run(crypto.createHash('sha256').update(credential, 'utf8').digest('hex'), credential.slice(0, 12), ADMIN, ADMIN).lastInsertRowid);
  /** @type {Req} */
  const req = { headers: { authorization: `Bearer ${credential}` } };
  let passed = false;
  requireAuth(req, {}, () => { passed = true; });
  assert.equal(passed, true);
  const actor = actorFromRequest(req);
  assert.equal(actor.kind, 'token');
  assert.equal(actor.userId, ADMIN);
  assert.equal(actor.role, 'member');
  assert.equal(actor.deviceId, tokenId);
  assert.equal(req.authActsAsMember, true, 'requireAuth marks the request (#4174)');
  // requireAuth resolved the admin's rights as a member's and kept the family role.
  assert.equal(actor.familyRole, 'parent');
});

/**
 * What makes a request of an administrator act as a member (#4174): the marker, set for a device
 * today and for an AI app connection later, or a device id without it (fail closed).
 * @type {Array<[string, Partial<Req>]>}
 */
const ACTS_AS_MEMBER = [
  ['the marker, no device id', { authActsAsMember: true, authDeviceId: null }],
  ['the marker and a device id', { authActsAsMember: true, authDeviceId: 7 }],
  ['a device id without the marker', { authDeviceId: 7 }],
];

for (const [name, fields] of ACTS_AS_MEMBER) {
  test(`an administrator acting as a member stays one everywhere a role is resolved: ${name}`, () => {
    const admin = seedUser('admin', 'other');
    db.prepare(`INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
      VALUES ('user', ?, 'module', 'budget', 'none'), ('user', ?, 'capability', 'notes_manage_household_categories', 'none')`)
      .run(String(admin), String(admin));
    const capability = 'notes_manage_household_categories';
    const key = { household: /** @type {const} */ (true) };

    // `admin` as the arriving role: a path that sets the marker and forgets the role must not open.
    for (const authRole of ['member', 'admin']) {
      const at = `arriving as ${authRole}`;
      const req = authed({ authMethod: 'api_token', authUserId: admin, authRole, authScopes: null, ...fields });
      assert.deepEqual(req.sessionModuleAccess, { budget: 'none' }, `${at}: module rights of a member, not null`);
      assert.equal(actorFromRequest(req).role, 'member', at);
      assert.equal(authorize(actorFromRequest(req), 'manage', key).allowed, false, at);
      assert.equal(requestHasCapability(db, req, capability), false, `${at}: capability`);
      assert.equal(userForRequest(req, { id: admin, role: 'admin' }).role, 'member', `${at}: userForRequest`);

      const now = requestAsOfNow(db, req);
      assert.ok(now);
      assert.equal(now.authRole, 'member', `${at}: after an await`);
      assert.deepEqual(now.sessionModuleAccess, { budget: 'none' }, `${at}: module rights after an await`);
      assert.equal(authorize(actorFromRequest(now), 'manage', key).allowed, false, `${at}: after an await`);
      assert.equal(requestHasCapability(db, now, capability), false, `${at}: capability after an await`);
      assert.equal(requestAsOfNow(db, now)?.authRole, 'member', `${at}: the marker survives a second re-read`);
    }
  });
}

for (const [name, fields] of ACTS_AS_MEMBER) {
  test(`rights that cannot be read close every module for a request that acts as a member: ${name}`, () => {
    /** @param {Req} req @param {string} at */
    const allClosed = (req, at) => {
      assert.notEqual(req.sessionModuleAccess, null, `${at}: null is full access`);
      // Every reader of the field, a module nobody knows and no module at all included.
      for (const key of [...PERMISSION_MODULES.map((module) => module.key), 'search', 'a-module-of-tomorrow', null, undefined]) {
        for (const access of /** @type {const} */ (['read', 'write'])) {
          assert.equal(moduleAccessVerdict(req.sessionModuleAccess, key, access), MODULE_ACCESS_DENIED, `${at}: ${key} ${access}`);
        }
      }
      for (const key of ['tasks', 'search', 'a-module-of-tomorrow']) {
        assert.equal(deniedModules(req.sessionModuleAccess).has(key), true, `${at}: ${key}`);
        assert.equal(mayReadModule(req, key), false, at);
        assert.equal(mayWriteModule(req, key), false, at);
      }
      // A set that is copied (services/household-modules.js) keeps the modules that were asked for.
      assert.deepEqual(['tasks', 'x'].filter((key) => ![...hiddenModulesFor(req, ['tasks', 'x'])].includes(key)), [], at);
      const actor = actorFromRequest(req);
      for (const action of /** @type {const} */ (['read', 'write'])) assert.equal(authorize(actor, action, { module: 'tasks' }).allowed, false, at);
      assert.deepEqual(listToolDefinitions(actor).filter((tool) => TOOL_DEFINITIONS.some((known) => known.name === tool.name && !BRIDGE.has(tool.name))), [], at);
    };
    const admin = seedUser('admin', 'other');
    const req = { authMethod: 'api_token', authUserId: admin, authRole: 'member', authScopes: null, ...fields };
    allClosed(withTableMissing('access_permissions', () => authed({ ...req })), 'the lookup throws');
    allClosed(authed({ ...req, authUserId: 999999 }), 'no such account');

    const open = authed({ ...req });
    assert.deepEqual(open.sessionModuleAccess ?? {}, {}, 'readable and without a rule: nothing taken away');
    const now = withTableMissing('access_permissions', () => requestAsOfNow(db, open));
    assert.ok(now);
    allClosed(now, 'after an await');
    // Everyone else keeps the answer of before.
    assert.equal(withTableMissing('access_permissions', () => sessionReq(MEMBER)).sessionModuleAccess, null);
  });
}

test('without the marker and without a device an administrator keeps the role: session and API token', () => {
  for (const req of [sessionReq(ADMIN, 'admin'), tokenReq(ADMIN, 'admin'), authed({ authMethod: 'api_token', authUserId: ADMIN, authRole: 'admin', authScopes: null, authDeviceId: null, authActsAsMember: false })]) {
    assert.equal(req.sessionModuleAccess, null);
    assert.equal(actorFromRequest(req).role, 'admin');
    assert.equal(requestAsOfNow(db, req)?.authRole, 'admin');
    assert.equal(userForRequest(req, { role: 'admin' }).role, 'admin');
    assert.equal(requestHasCapability(db, req, 'notes_manage_household_categories'), true);
  }
});

/** @param {Req} req @returns {string} what the gate of the own password and the own SSO link answers */
function ownSignInGate(req) {
  let answer = 'no answer';
  const res = { status: (/** @type {number} */ code) => ({ json: (/** @type {any} */ body) => { answer = `${code} ${body.reason}`; } }) };
  requireAppointForAdmin(req, res, () => { answer = 'passes'; });
  return answer;
}

for (const [who, userId] of /** @type {Array<[string, number]>} */ ([['administrator', ADMIN], ['member', MEMBER]])) {
  const marked = () => authed({ authMethod: 'api_token', authUserId: userId, authRole: 'member', authScopes: null, authDeviceId: null, authActsAsMember: true });

  test(`acting as a member never changes the own sign-in: ${who} (#4174)`, () => {
    assert.equal(ownSignInGate(marked()), '403 admin_required');
  });

  test(`acting as a member is no full access to the addresses of a contact: ${who} (#4174)`, () => {
    assert.deepEqual(contactActorFromRequest(/** @type {any} */ (marked())), { userId, isAdmin: false, fullAccess: false });
  });
}

test('the own sign-in and contact addresses: session, token and display as before, a device neither', () => {
  const device = authed({ authMethod: 'api_token', authUserId: ADMIN, authRole: 'member', authScopes: null, authDeviceId: 7, authActsAsMember: true });
  const answers = [sessionReq(ADMIN, 'admin'), sessionReq(MEMBER), tokenReq(ADMIN, 'admin'), tokenReq(MEMBER), displayReq(DISPLAY), device]
    .map((req) => [ownSignInGate(req), contactActorFromRequest(/** @type {any} */ (req)).fullAccess]);
  assert.deepEqual(answers, [
    ['passes', true], ['passes', true], ['403 browser_session_required', true], ['passes', true], ['passes', false],
    ['403 device_credential', false],
  ]);
});

test('requireAuth marks no integration token', () => {
  const credential = crypto.randomBytes(24).toString('hex');
  db.prepare(`INSERT INTO api_tokens (name, token_hash, token_prefix, created_by, subject_user_id) VALUES ('integration', ?, ?, ?, ?)`)
    .run(crypto.createHash('sha256').update(credential, 'utf8').digest('hex'), credential.slice(0, 12), ADMIN, ADMIN);
  /** @type {Req} */
  const req = { headers: { authorization: `Bearer ${credential}` } };
  requireAuth(req, {}, () => {});
  assert.equal(actorFromRequest(req).role, 'admin');
  assert.equal(req.authActsAsMember, false);
});

test('the family role comes along for a member, from the lookup requireAuth already makes', () => {
  const credential = crypto.randomBytes(24).toString('hex');
  db.prepare(`
    INSERT INTO api_tokens (name, token_hash, token_prefix, created_by, subject_user_id)
    VALUES ('kid', ?, ?, ?, ?)
  `).run(crypto.createHash('sha256').update(credential, 'utf8').digest('hex'), credential.slice(0, 12), ADMIN, KID);
  /** @type {Req} */
  const req = { headers: { authorization: `Bearer ${credential}` } };
  requireAuth(req, {}, () => {});
  const actor = actorFromRequest(req);
  assert.equal(actor.familyRole, 'child');
  assert.deepEqual(actor.moduleAccess, req.sessionModuleAccess);
  assert.equal(actor.moduleAccess?.tasks, 'none');
});

// --------------------------------------------------------------------------
// Once per request
// --------------------------------------------------------------------------

test('actorFromRequest builds once per request', () => {
  const req = sessionReq(MEMBER);
  const first = countQueries(() => actorFromRequest(req));
  assert.equal(first.queries.length, 2);
  const second = countQueries(() => actorFromRequest(req));
  assert.equal(second.queries.length, 0, 'the second call runs no query');
  assert.equal(second.result, first.result, 'and returns the same actor');
  // A new request is a new actor.
  assert.notEqual(actorFromRequest(sessionReq(MEMBER)), first.result);
});

// --------------------------------------------------------------------------
// Without a request
// --------------------------------------------------------------------------

test('actorForUser: an unknown account has no actor', () => {
  assert.equal(actorForUser(db, 999999), null);
  assert.equal(actorForUser(db, null), null);
});

test('actorForUser: role, family role and module rights from users and the matrix', () => {
  assert.deepEqual({ ...actorForUser(db, KID) }, {
    kind: 'system', userId: KID, role: 'member', familyRole: 'child',
    scopes: null, moduleAccess: { tasks: 'none' }, deviceId: null, unresolved: false,
  });
  const admin = actorForUser(db, ADMIN);
  assert.ok(admin);
  assert.equal(admin.role, 'admin');
  assert.equal(admin.moduleAccess, null);
  assert.ok(Object.isFrozen(admin));
});

// --------------------------------------------------------------------------
// actorForUser classifies display and guest (#2745)
// --------------------------------------------------------------------------

// Accounts only this table reads, seeded here so the tests above keep theirs.
const GUEST_ADMIN = seedUser('admin', 'parent'); // a guest row on an admin users row
const DISPLAY_ADMIN = seedUser('admin', 'parent'); // a display row on an admin users row
const DISPLAY_NARROW = seedUser('member'); // a display whose stored matrix denies the calendar
db.prepare('INSERT INTO split_expense_guest_users (user_id, group_id, created_by) VALUES (?, ?, ?)').run(GUEST_ADMIN, groupId, ADMIN);
for (const id of [DISPLAY_ADMIN, DISPLAY_NARROW]) {
  db.prepare('INSERT INTO display_accounts (user_id, created_by) VALUES (?, ?)').run(id, ADMIN);
}
db.prepare(`
  INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
  VALUES ('user', ?, 'module', 'calendar', 'none')
`).run(String(DISPLAY_NARROW));

const { DISPLAY_SCOPE_MODULES } = await import('../server/display-scopes.js');
const MODULE_KEYS = PERMISSION_MODULES.map((m) => m.key);
const ALL = Object.fromEntries(MODULE_KEYS.map((key) => [key, true]));
const NOTHING = Object.fromEntries(MODULE_KEYS.map((key) => [key, false]));
const CARD = Object.fromEntries(MODULE_KEYS.map((key) => [key, DISPLAY_SCOPE_MODULES.includes(key)]));

/** @param {any} actor @returns {Record<string, boolean>} */
function receives(actor) {
  return Object.fromEntries(MODULE_KEYS.map((key) => [key, authorize(actor, 'receive', { module: key }).allowed]));
}

test('actorForUser: the display card holds modules a display reads, and others it does not', () => {
  // Precondition for the table: a card that said yes or no to everything would
  // not tell a display from a member or a guest.
  assert.ok(Object.values(CARD).includes(true) && Object.values(CARD).includes(false), JSON.stringify(CARD));
  assert.equal(CARD.calendar, true);
  assert.equal(CARD.health, false);
});

test('actorForUser: kind, unresolved and receive over every permission module, per account', () => {
  /** @type {Array<[string, number, { kind: string, role: string, unresolved: boolean, receive: Record<string, boolean> }]>} */
  const rows = [
    ['member', MEMBER, { kind: 'system', role: 'member', unresolved: false, receive: ALL }],
    ['member with tasks: none', KID, { kind: 'system', role: 'member', unresolved: false, receive: { ...ALL, tasks: false } }],
    ['admin', ADMIN, { kind: 'system', role: 'admin', unresolved: false, receive: ALL }],
    ['display account', DISPLAY, { kind: 'display', role: 'member', unresolved: false, receive: CARD }],
    ['display on an admin row', DISPLAY_ADMIN, { kind: 'display', role: 'member', unresolved: false, receive: CARD }],
    ['display with a stored calendar: none', DISPLAY_NARROW, { kind: 'display', role: 'member', unresolved: false, receive: { ...CARD, calendar: false } }],
    ['split guest', GUEST, { kind: 'guest', role: 'member', unresolved: false, receive: NOTHING }],
    ['split guest on an admin row', GUEST_ADMIN, { kind: 'guest', role: 'admin', unresolved: false, receive: NOTHING }],
    ['guest and display at once', BOTH, { kind: 'guest', role: 'member', unresolved: true, receive: NOTHING }],
  ];
  for (const [name, id, want] of rows) {
    const actor = actorForUser(db, id);
    assert.ok(actor, name);
    assert.deepEqual(
      { kind: actor.kind, role: actor.role, unresolved: actor.unresolved, receive: receives(actor) },
      want,
      name,
    );
    assert.ok(Object.isFrozen(actor), name);
  }
});

test('actorForUser: an account that does not exist receives nothing', () => {
  assert.deepEqual(receives(actorForUser(db, 999999)), NOTHING);
});

test('actorForUser: a failed guest lookup closes like a guest, for member and admin', () => {
  for (const id of [MEMBER, ADMIN]) {
    const actor = withTableMissing('split_expense_guest_users', () => actorForUser(db, id));
    assert.ok(actor);
    assert.deepEqual({ kind: actor.kind, unresolved: actor.unresolved, receive: receives(actor) },
      { kind: 'guest', unresolved: true, receive: NOTHING }, `user ${id}`);
  }
});

test('actorForUser: a failed display lookup closes like a display, for member and admin', () => {
  for (const id of [MEMBER, ADMIN]) {
    const actor = withTableMissing('display_accounts', () => actorForUser(db, id));
    assert.ok(actor);
    assert.deepEqual({ kind: actor.kind, unresolved: actor.unresolved, receive: receives(actor) },
      { kind: 'display', unresolved: true, receive: CARD }, `user ${id}`);
  }
  // A guest stays a guest when only the display lookup fails.
  const guest = withTableMissing('display_accounts', () => actorForUser(db, GUEST));
  assert.deepEqual({ kind: guest?.kind, unresolved: guest?.unresolved }, { kind: 'guest', unresolved: true });
});

test('actorForUser: two lookups more than the users row and the matrix, for every account', () => {
  const member = countQueries(() => actorForUser(db, MEMBER)).queries;
  assert.equal(member.filter((sql) => /split_expense_guest_users/.test(sql)).length, 1, member.join('\n'));
  assert.equal(member.filter((sql) => /display_accounts/.test(sql)).length, 1, member.join('\n'));
  assert.equal(countQueries(() => actorForUser(db, 999999)).queries.length, 1, 'no lookup without a users row');
});

test('receive refuses a guest for every module; read and write of a request actor do not ask the kind', () => {
  // A request actor of a guest: the /api/v1 guest gate closes before any module
  // verdict, so read and write keep answering from scopes and module rights only.
  const req = sessionReq(GUEST);
  const actor = actorFromRequest(req);
  assert.equal(actor.kind, 'guest');
  for (const key of MODULE_KEYS) {
    assert.equal(authorize(actor, 'read', { module: key }).allowed, true, `read ${key}`);
    assert.equal(authorize(actor, 'write', { module: key }).allowed, true, `write ${key}`);
    assert.deepEqual({ ...authorize(actor, 'receive', { module: key }) }, { allowed: false, reason: 'guest' }, `receive ${key}`);
  }
});

test('mayReceiveFeed: receive, and never for a display; exported from server/authorize/index.ts', () => {
  const mayReceiveFeed = /** @type {any} */ (authorizeApi).mayReceiveFeed;
  assert.equal(typeof mayReceiveFeed, 'function');
  /** @type {Array<[number|null, Record<string, boolean>]>} */
  const rows = [[MEMBER, ALL], [KID, { ...ALL, tasks: false }], [ADMIN, ALL], [DISPLAY, NOTHING], [DISPLAY_ADMIN, NOTHING],
    [GUEST, NOTHING], [GUEST_ADMIN, NOTHING], [BOTH, NOTHING], [999999, NOTHING]];
  for (const [id, want] of rows) {
    const actor = actorForUser(db, id);
    assert.deepEqual(Object.fromEntries(MODULE_KEYS.map((key) => [key, mayReceiveFeed(actor, key)])), want, `user ${id}`);
  }
});

// actorForAccount (B9): read as a property, so the suite turns red on its test
// instead of failing on import before the export exists.
test('actorForAccount: from a loaded row, no users query, the display flag resolves a display', () => {
  const actorForAccount = /** @type {any} */ (authorizeApi).actorForAccount;
  assert.equal(typeof actorForAccount, 'function', 'actorForAccount is exported from server/authorize/index.ts');
  /** @type {string[]} */
  const seen = [];
  const counting = { prepare: (/** @type {string} */ sql) => { seen.push(sql); return db.prepare(sql); }, exec: (/** @type {string} */ sql) => db.exec(sql) };
  const kidRow = db.prepare('SELECT id, role, family_role FROM users WHERE id = ?').get(KID);
  assert.deepEqual({ ...actorForAccount(counting, kidRow) }, { ...actorForUser(db, KID) }, 'a family row: the actor of actorForUser');
  assert.ok(seen.every((sql) => !/FROM users/.test(sql)), 'no second users query');
  const displayRow = db.prepare('SELECT id, role, family_role FROM users WHERE id = ?').get(DISPLAY);
  const display = actorForAccount(db, displayRow, { isDisplay: true });
  assert.equal(display.kind, 'display');
  assert.equal(display.moduleAccess?.documents, 'none', 'a display reads no documents');
  assert.equal(display.moduleAccess?.calendar, 'read', 'a display reads the calendar');
  assert.ok(Object.isFrozen(display));
  const adminRow = db.prepare('SELECT id, role, family_role FROM users WHERE id = ?').get(ADMIN);
  assert.equal(actorForAccount(db, adminRow, { isDisplay: true }).moduleAccess, null, 'an admin row stays unrestricted');
});

test('householdAudience: no account, nothing else', () => {
  assert.deepEqual({ ...householdAudience() }, {
    kind: 'household', userId: null, role: null, familyRole: null,
    scopes: null, moduleAccess: null, deviceId: null, unresolved: false,
  });
  assert.ok(Object.isFrozen(householdAudience()));
});

// --------------------------------------------------------------------------
// No database on import
// --------------------------------------------------------------------------

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * Imports `file` in a fresh process whose DB_PATH points into an empty directory,
 * and returns what is in that directory afterwards. server/db.js opens (and
 * creates) its database on import, so any file there means db.js was loaded.
 * @param {string} file path from the repository root
 * @returns {string[]}
 */
function filesAfterImport(file) {
  const { run, dir } = importInChild(file, process.env);
  assert.equal(run.status, 0, `import of ${file} failed:\n${run.stderr}`);
  return readdirSync(dir);
}

/**
 * @param {string} file path from the repository root
 * @param {NodeJS.ProcessEnv} env
 */
function importInChild(file, env) {
  const dir = tempDir('authorize-no-db');
  const run = spawnSync(process.execPath, [
    '--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(join(ROOT, file)).href)});`,
  ], {
    env: { ...env, DB_PATH: join(dir, 'never.db'), LOG_LEVEL: 'error', DB_ENCRYPTION_AUTO_KEY: 'false' },
    encoding: 'utf8',
  });
  return { run, dir };
}

test('the probe sees a database: importing server/db.js creates one', () => {
  assert.ok(filesAfterImport('server/db.js').includes('never.db'));
});

test('server/authorize/ does not load server/db.js', () => {
  assert.deepEqual(filesAfterImport('server/authorize/index.ts'), []);
});

test('server/openapi.js does not load server/db.js (it reaches server/authorize/)', () => {
  assert.deepEqual(filesAfterImport('server/openapi.js'), []);
});

test('server/middleware/require-admin.js loads neither server/db.js nor server/auth.js (C1)', () => {
  const env = { ...process.env };
  delete env.SESSION_SECRET;
  // The probe sees server/auth.js: without SESSION_SECRET its import fails.
  const control = importInChild('server/auth.js', env).run;
  assert.notEqual(control.status, 0, 'server/auth.js imports without SESSION_SECRET');
  assert.match(control.stderr, /SESSION_SECRET/);
  const { run, dir } = importInChild('server/middleware/require-admin.js', env);
  assert.equal(run.status, 0, `import of require-admin.js without SESSION_SECRET failed:\n${run.stderr}`);
  assert.deepEqual(readdirSync(dir), []);
});
