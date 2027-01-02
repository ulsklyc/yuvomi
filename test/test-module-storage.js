/**
 * Test: settings storage of third-party modules (#4279)
 * Purpose: /api/v1/extensions/<module-id>/storage against the real server, with its
 *          real gates (sessions, API tokens, module rights, CSRF):
 *            - values per account and module, any JSON, replaced as a whole;
 *            - `none`, `read` and `write` of the `ext:<id>` right, also when the id
 *              is sent percent-encoded (the path gate does not know it then);
 *            - tokens without scopes, with the read, the write and a foreign scope;
 *            - both limits to the byte, counted in UTF-8, and nothing changed above;
 *            - 404 without the capability, for a disabled and a missing module;
 *            - the reset by an admin, who cannot read values of others;
 *            - an update of the module keeps the values, deleting the module or the
 *              account deletes them.
 *          The limits are written out here and not imported: the suite holds the
 *          promise of MODULES.md, not the constant.
 * Run: npm run test:module-storage
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';

import { startTestServer, cookieHeader } from './server-ready.js';
import { tempDir } from './tmp-dir.js';

const KB = 1024;
const MODULES_DIR = tempDir('yuvomi-module-storage-');

/** @param {string} id @param {object} capabilities */
function writeModule(id, capabilities, { version = '1.0.0', installed = false } = {}) {
  const dir = path.join(MODULES_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'module.json'), JSON.stringify({ id, name: id, version, entry: 'index.js', capabilities }));
  fs.writeFileSync(path.join(dir, 'index.js'), 'export async function render() {}\n');
  if (installed) {
    fs.writeFileSync(path.join(dir, '.yuvomi-install.json'), JSON.stringify({ source: 'zip', installedAt: '2026-01-01T00:00:00.000Z', approved: true }));
  }
}

writeModule('wall-demo', { storage: true });
writeModule('other-demo', { storage: true });
writeModule('full-demo', { storage: true });
writeModule('web-demo', { storage: true }, { installed: true });
writeModule('no-storage', { permissions: { module: { label: 'No storage' } } });
writeModule('bad-storage', { storage: 'yes' });

const { baseUrl } = await startTestServer({
  name: 'module-storage',
  env: {
    SESSION_SECRET: 'test-module-storage-secret-min32chars',
    MODULES_DIR,
    MODULES_ALLOW_WEB_INSTALL: 'true',
    RATE_LIMIT_MAX_ATTEMPTS: '1000',
  },
});
const API = `${baseUrl}/api/v1`;
const db = (await import('../server/db.js')).get();
const { removeUser } = await import('../server/services/user-removal.js');
const { replaceSubjectPermissions } = await import('../server/authorize/index.ts');

const PASSWORD = 'test-password-123';
const json = { 'Content-Type': 'application/json' };
const setup = await fetch(`${API}/auth/setup`, {
  method: 'POST', headers: json, body: JSON.stringify({ username: 'anna', display_name: 'Anna', password: PASSWORD }),
});
assert.equal(setup.status, 201, await setup.text());

/** @param {string} username */
async function signIn(username) {
  const res = await fetch(`${API}/auth/login`, { method: 'POST', headers: json, body: JSON.stringify({ username, password: PASSWORD }) });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  return { id: body.user.id, headers: { Cookie: cookieHeader(res.headers.get('set-cookie')), 'X-CSRF-Token': body.csrfToken } };
}

/**
 * A member with the password of the admin above, so that they can sign in.
 * @param {string} username
 */
function addMember(username) {
  const { password_hash: hash } = db.prepare("SELECT password_hash FROM users WHERE username = 'anna'").get();
  return Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, 'member')")
    .run(username, username, hash).lastInsertRowid);
}

/** @param {number} userId @param {string[] | null} scopes */
function addToken(userId, scopes) {
  const token = `test-${crypto.randomUUID()}`;
  db.prepare('INSERT INTO api_tokens (name, token_hash, token_prefix, created_by, scopes) VALUES (?, ?, ?, ?, ?)')
    .run('test', crypto.createHash('sha256').update(token).digest('hex'), token.slice(0, 8), userId, scopes ? JSON.stringify(scopes) : null);
  return { headers: { Authorization: `Bearer ${token}` } };
}

/** @param {{ headers: Record<string, string> }} who @param {string} method @param {string} route @param {unknown} [body] */
async function call(who, method, route, body) {
  const res = await fetch(`${API}${route}`, {
    method,
    headers: { ...who.headers, ...(body === undefined ? {} : json) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

/** @param {string} id @param {string} [key] */
const storage = (id, key) => `/extensions/${id}/storage${key ? `/${key}` : ''}`;
/** @param {string} id */
const count = (id) => db.prepare('SELECT COUNT(*) AS n FROM module_storage WHERE module_id = ?').get(id).n;
/** @param {number} userId @param {string} level */
const setRight = (userId, level) => replaceSubjectPermissions(db, 'user', userId, { modules: { 'ext:wall-demo': level }, widgets: {} });

const anna = await signIn('anna');
addMember('ben');
const ben = await signIn('ben');
addMember('cleo');
const cleo = await signIn('cleo');

test('a value is stored, read, replaced as a whole and deleted', async () => {
  assert.deepEqual((await call(ben, 'GET', storage('wall-demo'))).body, { data: {} });
  const missing = await call(ben, 'GET', storage('wall-demo', 'settings.v1'));
  assert.equal(missing.status, 404);
  assert.equal(missing.body.reason, 'module_storage_key_not_found');

  const put = await call(ben, 'PUT', storage('wall-demo', 'settings.v1'), { value: { days: 7, note: 'Küche' } });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.deepEqual(put.body.data.value, { days: 7, note: 'Küche' });
  assert.match(put.body.data.updated_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);

  await call(ben, 'PUT', storage('wall-demo', 'settings.v1'), { value: { night: true } });
  const one = await call(ben, 'GET', storage('wall-demo', 'settings.v1'));
  assert.equal(one.body.data.key, 'settings.v1');
  assert.deepEqual(one.body.data.value, { night: true });

  for (const value of [null, false, 0, '', [1, 'a'], 'text']) {
    await call(ben, 'PUT', storage('wall-demo', 'any'), { value });
    assert.deepEqual((await call(ben, 'GET', storage('wall-demo'))).body.data, { any: value, 'settings.v1': { night: true } });
  }

  assert.deepEqual((await call(ben, 'DELETE', storage('wall-demo', 'any'))).body, { data: { deleted: true } });
  assert.deepEqual((await call(ben, 'DELETE', storage('wall-demo', 'any'))).body, { data: { deleted: false } });
});

test('a body without value and a key outside the format are refused with 400', async () => {
  assert.equal((await call(ben, 'PUT', storage('wall-demo', 'x'), {})).status, 400);
  for (const key of ['.hidden', 'a%20b', '__proto__', 'a'.repeat(65)]) {
    const r = await call(ben, 'PUT', storage('wall-demo', key), { value: 1 });
    assert.equal(r.status, 400, key);
    assert.equal(r.body.reason, 'validation');
  }
  assert.equal((await call(ben, 'PUT', storage('wall-demo', 'a'.repeat(64)), { value: 1 })).status, 200);
  await call(ben, 'DELETE', storage('wall-demo', 'a'.repeat(64)));
});

test('accounts and modules do not see each other, an admin neither', async () => {
  await call(ben, 'PUT', storage('wall-demo', 'shared'), { value: 'ben' });
  await call(cleo, 'PUT', storage('wall-demo', 'shared'), { value: 'cleo' });
  assert.equal((await call(ben, 'GET', storage('wall-demo', 'shared'))).body.data.value, 'ben');
  assert.equal((await call(cleo, 'GET', storage('wall-demo', 'shared'))).body.data.value, 'cleo');
  assert.deepEqual((await call(anna, 'GET', storage('wall-demo'))).body, { data: {} });
  assert.deepEqual((await call(ben, 'GET', storage('other-demo'))).body, { data: {} });
  await call(cleo, 'DELETE', storage('wall-demo', 'shared'));
  assert.equal((await call(ben, 'GET', storage('wall-demo', 'shared'))).body.data.value, 'ben');
});

test('the ext:<id> right: none refuses, read reads, write writes', async () => {
  // Percent-encoded, the id names no module for the path gate in server/index.js.
  for (const id of ['wall-demo', 'wall%2Ddemo']) {
    setRight(ben.id, 'none');
    for (const { method, body } of [{ method: 'GET' }, { method: 'PUT', body: { value: 1 } }, { method: 'DELETE' }]) {
      const r = await call(ben, method, storage(id, 'shared'), body);
      assert.equal(r.status, 403, `${method} ${id}`);
      assert.equal(r.body.reason, 'module_access_denied');
    }
    assert.equal((await call(ben, 'GET', storage(id))).status, 403);

    setRight(ben.id, 'read');
    assert.equal((await call(ben, 'GET', storage(id, 'shared'))).body.data.value, 'ben');
    for (const { method, body } of [{ method: 'PUT', body: { value: 1 } }, { method: 'DELETE' }]) {
      const r = await call(ben, method, storage(id, 'shared'), body);
      assert.equal(r.status, 403, `${method} ${id}`);
      assert.equal(r.body.reason, 'module_read_only');
    }

    setRight(ben.id, 'write');
    assert.equal((await call(ben, 'PUT', storage(id, 'shared'), { value: 'ben' })).status, 200);
  }
});

test('API tokens follow their scopes', async () => {
  const full = addToken(ben.id, null);
  assert.equal((await call(full, 'GET', storage('wall-demo', 'shared'))).body.data.value, 'ben');

  const reader = addToken(ben.id, ['ext:wall-demo:read']);
  assert.equal((await call(reader, 'GET', storage('wall-demo', 'shared'))).status, 200);
  assert.equal((await call(reader, 'PUT', storage('wall-demo', 'shared'), { value: 1 })).status, 403);
  assert.equal((await call(reader, 'DELETE', storage('wall-demo', 'shared'))).status, 403);

  const writer = addToken(ben.id, ['ext:wall-demo:write']);
  assert.equal((await call(writer, 'PUT', storage('wall-demo', 'token'), { value: 1 })).status, 200);
  assert.equal((await call(writer, 'DELETE', storage('wall-demo', 'token'))).status, 200);
  assert.equal((await call(writer, 'GET', storage('other-demo'))).status, 403);

  const foreign = addToken(ben.id, ['tasks:write', 'ext:other-demo:write']);
  for (const id of ['wall-demo', 'wall%2Ddemo']) assert.equal((await call(foreign, 'GET', storage(id))).status, 403, id);
});

test('16 KB per value, to the byte and in UTF-8', async () => {
  // The JSON text of a string is the string plus two quotes.
  assert.equal((await call(cleo, 'PUT', storage('full-demo', 'v'), { value: 'x'.repeat(16 * KB - 2) })).status, 200);
  const over = await call(cleo, 'PUT', storage('full-demo', 'v'), { value: 'y'.repeat(16 * KB - 1) });
  assert.equal(over.status, 413);
  assert.equal(over.body.reason, 'module_storage_value_too_large');
  assert.equal((await call(cleo, 'GET', storage('full-demo', 'v'))).body.data.value[0], 'x', 'the old value stays');
  // Half as many characters, two bytes each.
  assert.equal((await call(cleo, 'PUT', storage('full-demo', 'v'), { value: 'ä'.repeat(8 * KB) })).status, 413);
  assert.equal((await call(cleo, 'PUT', storage('full-demo', 'v'), { value: 'ä'.repeat(8 * KB - 1) })).status, 200);
});

test('64 KB per module and account, names of the keys included', async () => {
  await call(cleo, 'DELETE', storage('full-demo', 'v'));
  const value = 'x'.repeat(16 * KB - 3); // with quotes and a one-letter key: 16 KB
  for (const key of ['a', 'b', 'c', 'd']) {
    assert.equal((await call(cleo, 'PUT', storage('full-demo', key), { value })).status, 200, key);
  }
  const over = await call(cleo, 'PUT', storage('full-demo', 'e'), { value: 0 });
  assert.equal(over.status, 413);
  assert.equal(over.body.reason, 'module_storage_full');
  assert.equal((await call(cleo, 'GET', storage('full-demo', 'e'))).status, 404);
  // Three bytes free: a two-letter key with `0` fits, a three-letter one does not.
  await call(cleo, 'PUT', storage('full-demo', 'd'), { value: value.slice(3) });
  assert.equal((await call(cleo, 'PUT', storage('full-demo', 'eee'), { value: 0 })).body.reason, 'module_storage_full');
  assert.equal((await call(cleo, 'PUT', storage('full-demo', 'ee'), { value: 0 })).status, 200);
  // Replacing counts the new value only, and the other accounts and modules have their own 64 KB.
  assert.equal((await call(cleo, 'PUT', storage('full-demo', 'a'), { value })).status, 200);
  assert.equal((await call(ben, 'PUT', storage('full-demo', 'e'), { value: 0 })).status, 200);
  assert.equal((await call(cleo, 'PUT', storage('other-demo', 'e'), { value: 0 })).status, 200);
});

test('404 without the capability, for a disabled, a broken and a missing module', async () => {
  /** @param {string} id */
  const refused = async (id) => {
    for (const { method, body } of [{ method: 'GET' }, { method: 'PUT', body: { value: 1 } }, { method: 'DELETE' }]) {
      const r = await call(cleo, method, storage(id, 'e'), body);
      assert.equal(r.status, 404, `${method} ${id}`);
      assert.equal(r.body.reason, 'module_storage_unavailable');
    }
    assert.equal((await call(cleo, 'GET', storage(id))).body.reason, 'module_storage_unavailable');
  };
  for (const id of ['no-storage', 'bad-storage', 'not-there', 'Wall-Demo']) await refused(id);

  assert.equal((await call(anna, 'PATCH', '/modules/other-demo', { enabled: false })).status, 200);
  await refused('other-demo');
  assert.equal((await call(anna, 'PATCH', '/modules/other-demo', { enabled: true })).status, 200);
  assert.equal((await call(cleo, 'GET', storage('other-demo', 'e'))).body.data.value, 0, 'switching off keeps the values');
});

test('the manifest: storage shows in the module list and brings the permission row', async () => {
  const list = (await call(anna, 'GET', '/modules?admin=1')).body.data;
  /** @param {string} id */
  const find = (id) => list.find((/** @type {{ id: string }} */ m) => m.id === id);
  assert.equal(find('wall-demo').capabilities.storage, true);
  assert.equal(find('wall-demo').capabilities.permissionModuleKey, 'ext:wall-demo');
  assert.equal(find('no-storage').capabilities.storage, false);
  assert.match(find('bad-storage').error, /capabilities\.storage must be true or false/);
});

test('only an admin resets a module, for everybody and without a limited token', async () => {
  await call(anna, 'PUT', storage('full-demo', 'mine'), { value: 1 });
  const others = count('other-demo');
  const before = count('full-demo');
  assert.ok(before >= 6 && others > 0);

  const member = await call(cleo, 'DELETE', storage('full-demo'));
  assert.equal(member.status, 403);
  assert.equal(member.body.reason, 'admin_required');
  assert.equal((await call(addToken(anna.id, ['ext:full-demo:write']), 'DELETE', storage('full-demo'))).status, 403);
  assert.equal(count('full-demo'), before);

  assert.deepEqual((await call(anna, 'DELETE', storage('full-demo'))).body, { data: { deleted: before } });
  assert.equal(count('full-demo'), 0);
  assert.equal(count('other-demo'), others);
});

test('an update of the module keeps the values, deleting it under Settings deletes them', async () => {
  await call(ben, 'PUT', storage('web-demo', 'k'), { value: 'kept' });
  await call(cleo, 'PUT', storage('web-demo', 'k'), { value: 'kept' });
  writeModule('web-demo', { storage: true }, { version: '2.0.0', installed: true });
  assert.equal((await call(ben, 'GET', storage('web-demo', 'k'))).body.data.value, 'kept');

  const removed = await call(anna, 'DELETE', '/modules/web-demo');
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal(count('web-demo'), 0);
  assert.ok(count('other-demo') > 0);
});

test('deleting the account deletes its values, and they do not keep it from being deleted', async () => {
  const dora = addMember('dora');
  db.prepare("INSERT INTO module_storage (module_id, user_id, key, value) VALUES ('wall-demo', ?, 'k', '1')").run(dora);
  removeUser(db, dora);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users WHERE id = ?').get(dora).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM module_storage WHERE user_id = ?').get(dora).n, 0);
});
