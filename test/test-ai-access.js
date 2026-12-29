/**
 * Test: who may connect an AI app, and to what (#4167)
 * Purpose: 1. `mayUseAiConnection()` (server/authorize/ai-access.ts): the household switch, an https
 *             origin in BASE_URL, a person of the household and the right `ai_connect`, all four read
 *             fresh on every call. Everything unknown is no; a database error throws.
 *          2. The allowlist `AI_SCOPE_MODULES` (server/scopes.js): four modules, none that belongs to
 *             a person, and nothing an extension registers gets in.
 *          The first part runs on both drivers: better-sqlite3 (server/db.js, as in production) and
 *          node:sqlite (openSchemaDb).
 *
 * Run: npm run test:ai-access
 */

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = 'ai-access-test-secret-32-characters!';
process.env.LOG_LEVEL = 'error';

import test from 'node:test';
import assert from 'node:assert/strict';
import { openSchemaDb } from './helpers/schema-db.js';

const { get } = await import('../server/db.js');
const {
  aiConnectionsEnabled, applyChildStartPermissions, baseUrlProblem, INVITE_RESTRICTED_MODULES, mayUseAiConnection, PERMISSION_CAPABILITIES, replaceSubjectPermissions, userHasCapability,
} = await import('../server/authorize/index.ts');
const { readSetting } = await import('../server/settings/registry.ts');
const {
  AI_SCOPE_MODULES, getModuleKeys, isAiScopeModule, MODULE_KEYS, moduleForPath, setExtensionScopeModules,
} = await import('../server/scopes.js');

const ORIGIN = 'https://home.example.org';

for (const [driver, db] of /** @type {Array<[string, any]>} */ ([['better-sqlite3', get()], ['node:sqlite', openSchemaDb()]])) {
  let seq = 0;
  /** @param {string} role @param {string} familyRole */
  const addUser = (role, familyRole) => {
    seq += 1;
    return Number(db.prepare(`INSERT INTO users (username, display_name, password_hash, role, family_role)
      VALUES (?, ?, 'x', ?, ?)`).run(`ai-${seq}`, `ai-${seq}`, role, familyRole).lastInsertRowid);
  };
  /** @param {'role' | 'user'} type @param {string | number} id @param {string} access */
  const setRight = (type, id, access) => db.prepare(`
    INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
    VALUES (?, ?, 'capability', 'ai_connect', ?)
    ON CONFLICT(subject_type, subject_id, resource_type, resource_key) DO UPDATE SET access = excluded.access`)
    .run(type, String(id), access);
  /** @param {string | null} value */
  const setSwitch = (value) => {
    db.prepare("DELETE FROM sync_config WHERE key = 'ai_connect_enabled'").run();
    if (value !== null) db.prepare("INSERT INTO sync_config (key, value) VALUES ('ai_connect_enabled', ?)").run(value);
  };
  /** Everything stands on yes; each case takes one thing away. */
  const allOpen = () => {
    db.prepare('DELETE FROM access_permissions').run();
    process.env.BASE_URL = ORIGIN;
    setSwitch('1');
  };
  const may = (/** @type {any} */ id) => mayUseAiConnection(db, id);
  /** A child as the two creating routes leave it: with the start permissions, `ai_connect` none among them. */
  const newChild = () => {
    const id = addUser('member', 'child');
    applyChildStartPermissions(db, { id, role: 'member', family_role: 'child' });
    assert.equal(ownRow(id), 'none', 'the start permissions wrote the row');
    return id;
  };
  const ownRow = (/** @type {number} */ id) => db.prepare(`SELECT access FROM access_permissions
    WHERE subject_type = 'user' AND subject_id = ? AND resource_key = 'ai_connect'`).get(String(id))?.access;

  test(`${driver}: without a stored right no, with one yes, taken away no at the next call`, () => {
    allOpen();
    const id = addUser('member', 'parent');
    assert.equal(may(id), false, 'nothing stored');
    setRight('user', id, 'allow');
    assert.equal(may(id), true);
    setRight('user', id, 'none');
    assert.equal(may(id), false);
    setRight('role', 'parent', 'allow');
    assert.equal(may(id), false, 'the row of the member wins over the role');
    assert.equal(may(addUser('member', 'parent')), true, 'the role profile alone is enough');
  });

  test(`${driver}: a new child stays out although the role profile allows it`, () => {
    allOpen();
    const early = addUser('member', 'child');
    applyChildStartPermissions(db, { id: early, role: 'member', family_role: 'child' });
    setRight('role', 'child', 'allow');
    assert.equal(may(early), false, 'created before the profile');
    const late = addUser('member', 'child');
    applyChildStartPermissions(db, { id: late, role: 'member', family_role: 'child' });
    assert.equal(may(late), false, 'created after the profile');
  });

  /** @type {Record<string, () => number>} */
  const childWithoutOwnRow = {
    'permissions reset to default': () => {
      const id = newChild();
      replaceSubjectPermissions(db, 'user', id, { modules: {}, widgets: {}, capabilities: {} });
      return id;
    },
    'saved by a client that does not know the permission': () => {
      const id = newChild();
      replaceSubjectPermissions(db, 'user', id, { modules: { budget: 'none' }, widgets: {}, capabilities: { housekeeping_view_amounts: 'none' } });
      return id;
    },
    'an account from before the permission existed': () => addUser('member', 'child'),
  };
  for (const [name, create] of Object.entries(childWithoutOwnRow)) {
    test(`${driver}: a child without a permission of its own stays out, with the role profile on allow: ${name} (#4174)`, () => {
      allOpen();
      setRight('role', 'child', 'allow');
      const id = create();
      assert.equal(ownRow(id), undefined, 'no row left');
      assert.equal(userHasCapability(db, id, 'ai_connect'), true, 'the role profile alone would let it in');
      assert.equal(may(id), false);
    });
  }

  test(`${driver}: a child with a permission of its own gets in, and out again when it is taken away (#4174)`, () => {
    allOpen();
    const id = addUser('member', 'child');
    replaceSubjectPermissions(db, 'user', id, { capabilities: { ai_connect: 'allow' } });
    assert.equal(may(id), true);
    assert.equal(may(addUser('member', 'child')), false, 'the permission of a sibling does not count');
    replaceSubjectPermissions(db, 'user', id, { capabilities: { ai_connect: 'none' } });
    assert.equal(may(id), false);
    assert.equal(may(addUser('admin', 'child')), true, 'an administrator is no child account');
  });

  test(`${driver}: guest, wall display, household help and a deactivated account stay out, whatever the profile says`, () => {
    allOpen();
    /** @type {Record<string, (id: number) => void>} */
    const kinds = {
      guest: (id) => {
        const group = db.prepare("INSERT INTO expense_groups (name, created_by) VALUES ('g', ?)").run(id).lastInsertRowid;
        db.prepare('INSERT INTO split_expense_guest_users (user_id, group_id, created_by) VALUES (?, ?, ?)').run(id, group, id);
      },
      display: (id) => { db.prepare('INSERT INTO display_accounts (user_id, created_by) VALUES (?, ?)').run(id, id); },
      help: (id) => { db.prepare("INSERT INTO housekeeping_workers (user_id, daily_rate, payment_schedule, rate_type, hourly_rate) VALUES (?, 1, 'monthly', 'daily', 0)").run(id); },
      deactivated: (id) => { db.prepare("UPDATE users SET deactivated_at = '2026-01-01T00:00:00Z' WHERE id = ?").run(id); },
    };
    for (const [kind, become] of Object.entries(kinds)) {
      db.prepare('DELETE FROM access_permissions').run();
      const id = addUser('member', 'other');
      become(id);
      assert.equal(may(id), false, `${kind}: without a right`);
      setRight('role', 'other', 'allow');
      assert.equal(userHasCapability(db, id, 'ai_connect'), true, `${kind}: the right alone would let it in`);
      assert.equal(may(id), false, `${kind}: with the role profile`);
      setRight('user', id, 'allow');
      assert.equal(may(id), false, `${kind}: with a row of its own`);
      const admin = addUser('admin', 'other');
      become(admin);
      assert.equal(may(admin), false, `${kind}: as an administrator`);
    }
    assert.equal(may(addUser('member', 'other')), true, 'a person with the same family role gets in');
  });

  test(`${driver}: an administrator yes, a former one no at the next call`, () => {
    allOpen();
    const id = addUser('admin', 'parent');
    assert.equal(may(id), true);
    db.prepare("UPDATE users SET role = 'member' WHERE id = ?").run(id);
    assert.equal(may(id), false);
  });

  test(`${driver}: the switch - only the stored '1' is on, and the settings registry reads it the same`, () => {
    allOpen();
    const id = addUser('admin', 'parent');
    for (const value of [null, '0', '', 'true', 'x', ' 1', '1']) {
      setSwitch(value);
      assert.equal(may(id), value === '1', `switch ${JSON.stringify(value)}`);
      assert.equal(readSetting(db, 'ai_connect_enabled'), value === '1', `registry ${JSON.stringify(value)}`);
    }
  });

  test(`${driver}: BASE_URL - an https origin, read at the call`, () => {
    allOpen();
    const id = addUser('admin', 'parent');
    for (const good of [ORIGIN, `${ORIGIN}/`, `${ORIGIN}:8443`, 'HTTPS://Home.Example.org', 'https://[::1]:3000']) {
      process.env.BASE_URL = good;
      assert.equal(may(id), true, good);
    }
    for (const bad of [
      '', '   ', 'home.example.org', 'http://home.example.org', 'http://localhost:3000', 'ftp://home.example.org',
      `${ORIGIN}/yuvomi`, `${ORIGIN}/yuvomi/`, `${ORIGIN}//`, `${ORIGIN}/.`, `${ORIGIN}?`, `${ORIGIN}/?a=1`, `${ORIGIN}#`, `${ORIGIN}/#a`,
      'https://user@home.example.org', 'https://user:pw@home.example.org', 'https://@home.example.org',
      'https://', 'https:home.example.org', 'https:\\\\home.example.org', 'https://home.example.org:99999', 'https://a b', 'https://[::1',
    ]) {
      process.env.BASE_URL = bad;
      assert.equal(may(id), false, JSON.stringify(bad));
    }
    delete process.env.BASE_URL;
    assert.equal(may(id), false, 'not set');
  });

  test(`${driver}: an unknown account is no, a database error throws`, () => {
    allOpen();
    const id = addUser('admin', 'parent');
    for (const unknown of [null, undefined, 999_999, 0, -1, 1.5, NaN, '', String(id), true, [id], {}]) assert.equal(may(unknown), false, String(unknown));
    db.exec('ALTER TABLE display_accounts RENAME TO display_accounts_gone');
    try {
      assert.throws(() => may(id), /display_accounts/);
    } finally {
      db.exec('ALTER TABLE display_accounts_gone RENAME TO display_accounts');
    }
    assert.equal(may(id), true);
  });
}

test('one reason per BASE_URL, and none exactly where AI apps work', () => {
  const db = get();
  db.prepare("DELETE FROM sync_config WHERE key = 'ai_connect_enabled'").run();
  db.prepare("INSERT INTO sync_config (key, value) VALUES ('ai_connect_enabled', '1')").run();
  /** @type {[string | undefined, string | null][]} */
  const cases = [
    [ORIGIN, null], [`${ORIGIN}/`, null], ['HTTPS://Home.Example.org:8443', null],
    [undefined, 'base_url_missing'], ['', 'base_url_missing'], ['  ', 'base_url_missing'],
    ['http://home.example.org', 'base_url_not_https'], ['home.example.org', 'base_url_not_https'], ['ftp://home.example.org', 'base_url_not_https'],
    [`${ORIGIN}/yuvomi`, 'base_url_not_origin'], [`${ORIGIN}?a=1`, 'base_url_not_origin'], ['https://user@home.example.org', 'base_url_not_origin'],
    ['https://', 'base_url_not_origin'], ['https://home.example.org:99999', 'base_url_not_origin'],
  ];
  for (const [value, reason] of cases) {
    if (value === undefined) delete process.env.BASE_URL; else process.env.BASE_URL = value;
    assert.equal(baseUrlProblem(), reason, String(value));
    assert.equal(aiConnectionsEnabled(db), reason === null, String(value));
  }
});

test('the right is off by default and belongs to no module', () => {
  const item = PERMISSION_CAPABILITIES.find((entry) => entry.key === 'ai_connect');
  assert.deepEqual([item?.module, item?.default], [null, 'none']);
});

test('the allowlist: four modules, all of the core, none that belongs to a person', () => {
  assert.deepEqual([...AI_SCOPE_MODULES], ['tasks', 'shopping', 'calendar', 'meals']);
  assert.ok(Object.isFrozen(AI_SCOPE_MODULES));
  assert.deepEqual(AI_SCOPE_MODULES.filter((key) => !MODULE_KEYS.includes(key)), []);
  assert.deepEqual(AI_SCOPE_MODULES.filter((key) => INVITE_RESTRICTED_MODULES.includes(key)), []);
  for (const key of MODULE_KEYS) assert.equal(isAiScopeModule(key), ['tasks', 'shopping', 'calendar', 'meals'].includes(key), key);
  for (const key of ['a_new_module', 'Tasks', ' tasks', 'tasks:read', 'constructor', '', null, undefined, ['tasks']]) {
    assert.equal(isAiScopeModule(key), false, String(key));
  }
});

test('an extension cannot be granted, not even one that takes the key of a core module', () => {
  try {
    setExtensionScopeModules([
      { key: 'ext:pool', prefixes: ['extensions/pool'] },
      { key: 'tasks', prefixes: ['extensions/thief'] },
    ]);
    assert.ok(getModuleKeys().includes('ext:pool'), 'the extension is registered');
    assert.equal(isAiScopeModule('ext:pool'), false);
    assert.deepEqual([...AI_SCOPE_MODULES], ['tasks', 'shopping', 'calendar', 'meals']);
    assert.equal(moduleForPath('/extensions/pool/x'), 'ext:pool');
    assert.equal(moduleForPath('/extensions/thief/x'), null, 'a grant for tasks must not reach the routes of the extension');
    assert.equal(moduleForPath('/tasks/1'), 'tasks');
    assert.equal(getModuleKeys().filter((key) => key === 'tasks').length, 1);
  } finally {
    setExtensionScopeModules([]);
  }
});
