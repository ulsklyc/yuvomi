/**
 * Test: the icon of a category (#1991, first step)
 * Purpose: shopping, contact and inventory categories and pantry locations take
 *          `icon` on create and update, check its shape as quick links do, keep
 *          the stored one when the field is left out, change it without
 *          renaming, and refuse a member who may only read.
 * Run: npm run test:category-icons
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';

const dbmod = await import('../server/db.js');
const { default: shoppingRouter } = await import('../server/routes/shopping/index.ts');
const { default: contactsRouter } = await import('../server/routes/contacts.js');
const { default: inventoryRouter } = await import('../server/routes/inventory/index.js');
const { default: pantryRouter } = await import('../server/routes/pantry.js');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const { sendModuleGateRefusal } = await import('../server/middleware/gate-now.js');
const { moduleAccessVerdict } = await import('../server/authorize/modules.ts');
const { sessionModuleAccessRequirement } = await import('../server/scopes.js');
const db = dbmod.get();

const USER = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('a', 'A', 'x', 'admin')").run().lastInsertRowid);
const READ_ONLY = { shopping: 'read', contacts: 'read', inventory: 'read', pantry: 'read' };

const app = express();
app.use(express.json());
app.use(defaultEmptyBody);
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
  const reader = req.get('x-actor') === 'reader';
  req.authUserId = USER;
  req.authRole = reader ? 'member' : 'admin';
  req.authMethod = 'session';
  req.session = { userId: USER, role: req.authRole };
  req.sessionModuleAccess = reader ? READ_ONLY : null;
  next();
});
// The rule of the module gate of server/index.js.
app.use('/api/v1', (/** @type {any} */ req, /** @type {any} */ res, /** @type {() => void} */ next) => {
  const { moduleKey, access } = sessionModuleAccessRequirement(req.path, req.method);
  if (sendModuleGateRefusal(res, moduleAccessVerdict(req.sessionModuleAccess, moduleKey, access))) return;
  next();
});
app.use('/api/v1/shopping', shoppingRouter);
app.use('/api/v1/contacts', contactsRouter);
app.use('/api/v1/inventory', inventoryRouter);
app.use('/api/v1/pantry', pantryRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
/** @type {string} */
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}`)));
test.after(() => server.close());

/** @param {string} method @param {string} path @param {unknown} [json] @param {string} [actor] */
async function call(method, path, json, actor) {
  /** @type {Record<string, string>} */
  const headers = { 'Content-Type': 'application/json' };
  if (actor) headers['x-actor'] = actor;
  const res = await fetch(`${baseUrl}/api/v1${path}`, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const HOSTILE = ['"><img src=x onerror=alert(1)>', 'Car', 'car park', '-car', 'a'.repeat(49)];

const MODULES = [
  { label: 'shopping categories', base: '/shopping/categories', table: 'shopping_categories', key: 'id', fallback: 'tag', seed: "name = 'Backwaren'" },
  { label: 'contact categories', base: '/contacts/categories', table: 'contact_categories', key: 'key', fallback: 'tag', seed: "key = 'doctor'" },
  { label: 'inventory categories', base: '/inventory/categories', table: 'inventory_categories', key: 'key', fallback: 'package', seed: 'label_key IS NOT NULL' },
  { label: 'pantry locations', base: '/pantry/locations', table: 'pantry_locations', key: 'id', fallback: 'package', seed: "name = 'Keller'" },
];

for (const m of MODULES) {
  /** @param {unknown} id */
  const row = (id) => db.prepare(`SELECT * FROM ${m.table} WHERE ${m.key} = ?`).get(id);
  const create = async (/** @type {Record<string, unknown>} */ fields) => call('POST', m.base, fields);

  test(`${m.label}: create takes the icon, without one it is ${m.fallback}`, async () => {
    const chosen = await create({ name: `${m.table} chosen`, icon: ' apple ' });
    assert.equal(chosen.status, 201, JSON.stringify(chosen.body));
    assert.equal(chosen.body.data.icon, 'apple');
    for (const [i, icon] of [undefined, null, ''].entries()) {
      const plain = await create({ name: `${m.table} plain ${i}`, icon });
      assert.equal(plain.status, 201, JSON.stringify(plain.body));
      assert.equal(plain.body.data.icon, m.fallback);
    }
  });

  test(`${m.label}: the icon changes alone, the name stays`, async () => {
    const before = db.prepare(`SELECT * FROM ${m.table} WHERE ${m.seed}`).get();
    const res = await call('PUT', `${m.base}/${before[m.key]}`, { icon: 'bike' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.icon, 'bike');
    const after = row(before[m.key]);
    assert.deepEqual({ ...after, icon: before.icon }, before, 'name and translation key of a built-in stay');
  });

  test(`${m.label}: a request without an icon keeps the stored one`, async () => {
    const made = (await create({ name: `${m.table} keep`, icon: 'leaf' })).body.data;
    for (const [i, body] of [{}, { icon: null }, { icon: '' }].entries()) {
      const res = await call('PUT', `${m.base}/${made[m.key]}`, { name: `${m.table} kept ${i}`, ...body });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.data.icon, 'leaf');
    }
  });

  test(`${m.label}: a hostile or malformed icon name is a 400 and nothing changes`, async () => {
    const made = (await create({ name: `${m.table} hostile`, icon: 'leaf' })).body.data;
    for (const icon of [...HOSTILE, 7, ['car']]) {
      const put = await call('PUT', `${m.base}/${made[m.key]}`, { name: `${m.table} other`, icon });
      assert.equal(put.status, 400, `${JSON.stringify(icon)} ${JSON.stringify(put.body)}`);
      const post = await create({ name: `${m.table} never`, icon });
      assert.equal(post.status, 400, `${JSON.stringify(icon)} ${JSON.stringify(post.body)}`);
    }
    assert.deepEqual({ name: row(made[m.key]).name, icon: row(made[m.key]).icon }, { name: `${m.table} hostile`, icon: 'leaf' });
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${m.table} WHERE name = ?`).get(`${m.table} never`).n, 0);
  });

  test(`${m.label}: a name stored before the rule can be sent back unchanged, not chosen anew`, async () => {
    const made = (await create({ name: `${m.table} legacy` })).body.data;
    db.prepare(`UPDATE ${m.table} SET icon = 'Leaf' WHERE ${m.key} = ?`).run(made[m.key]);
    const renamed = await call('PUT', `${m.base}/${made[m.key]}`, { name: `${m.table} legacy renamed`, icon: 'Leaf' });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.deepEqual([renamed.body.data.name, renamed.body.data.icon], [`${m.table} legacy renamed`, 'Leaf']);
    assert.equal((await call('PUT', `${m.base}/${made[m.key]}`, { icon: 'Bike' })).status, 400);
    assert.equal((await create({ name: `${m.table} legacy new`, icon: 'Leaf' })).status, 400);
  });

  test(`${m.label}: a change that names neither field is a 400`, async () => {
    const before = db.prepare(`SELECT * FROM ${m.table} WHERE ${m.seed}`).get();
    const res = await call('PUT', `${m.base}/${before[m.key]}`, {});
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.deepEqual(row(before[m.key]), before);
  });

  test(`${m.label}: a member with read access is refused with 403`, async () => {
    const before = db.prepare(`SELECT * FROM ${m.table} WHERE ${m.seed}`).get();
    const put = await call('PUT', `${m.base}/${before[m.key]}`, { icon: 'car' }, 'reader');
    assert.equal(put.status, 403);
    assert.equal(put.body.reason, 'module_read_only');
    assert.equal((await call('POST', m.base, { name: 'x', icon: 'car' }, 'reader')).status, 403);
    assert.deepEqual(row(before[m.key]), before);
  });
}
