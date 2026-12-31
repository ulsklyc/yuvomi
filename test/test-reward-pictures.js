/**
 * Test: a picture on a reward, kept with each redemption (#1755)
 * Purpose: upload checks, the stored copy a redemption keeps, who may read a
 *          picture, and that no picture is left behind without a row pointing
 *          at it. Measured over the REAL server: the module gate, token scopes,
 *          the split guest gate and the display rules live in server/index.js.
 * Run: npm run test:reward-pictures
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { startTestServer, cookieHeader } from './server-ready.js';

const { baseUrl: BASE } = await startTestServer({
  name: 'reward-pictures',
  env: { SESSION_SECRET: 'test-reward-pictures-secret-32chars' },
});
const db = () => dbmod.get();
const dbmod = await import('../server/db.js');
const { DISPLAY_COOKIE } = await import('../server/services/display-accounts.js');

/** Two different 1x1 PNGs and a JPEG header: real signatures. */
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpJtwAAAABJRU5ErkJggg==';
const PNG_2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** @param {Record<string, string>} headers @param {string} method @param {string} path @param {unknown} [body] */
async function request(headers, method, path, body) {
  const res = await fetch(`${BASE}/api/v1${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = Buffer.from(await res.arrayBuffer());
  let json = null;
  if ((res.headers.get('content-type') || '').includes('application/json')) json = JSON.parse(raw.toString());
  return { status: res.status, headers: res.headers, body: json, raw };
}

await request({}, 'POST', '/auth/setup', { username: 'admin', display_name: 'Admin', password: 'adminpass123' });

/** @param {string} username @param {string} password */
async function session(username, password) {
  const res = await request({}, 'POST', '/auth/login', { username, password });
  assert.equal(res.status, 200, `login ${username}`);
  const Cookie = cookieHeader(res.headers.get('set-cookie'));
  const me = await request({ Cookie }, 'GET', '/auth/me');
  return { Cookie, 'X-CSRF-Token': me.body.csrfToken };
}

const adminHeaders = await session('admin', 'adminpass123');
/** @param {string} method @param {string} path @param {unknown} [body] */
const admin = (method, path, body) => request(adminHeaders, method, path, body);

/** @param {string} username */
async function member(username, family_role = 'child') {
  const created = await admin('POST', '/auth/users', { username, display_name: username, password: `${username}-pass-123`, family_role });
  assert.equal(created.status, 201);
  const id = created.body.user.id;
  const headers = await session(username, `${username}-pass-123`);
  return { id, call: (/** @type {string} */ method, /** @type {string} */ path, /** @type {unknown} */ body = undefined) => request(headers, method, path, body) };
}

const kid = await member('kid');
const sibling = await member('sibling');
const outsider = await member('outsider', 'other');
const guest = await member('guest', 'other');
db().prepare("INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access) VALUES ('user', ?, 'module', 'rewards', 'none')")
  .run(String(outsider.id));
const groupId = db().prepare("INSERT INTO expense_groups (name, created_by) VALUES ('trip', 1)").run().lastInsertRowid;
db().prepare('INSERT INTO split_expense_guest_users (user_id, group_id, created_by) VALUES (?, ?, 1)').run(guest.id, groupId);

for (const who of [kid, sibling]) {
  assert.equal((await admin('PUT', `/rewards/participants/${who.id}`, { enabled: true })).status, 200);
  assert.equal((await admin('POST', '/rewards/bonus', { user_id: who.id, delta: 1000 })).status, 201);
}

async function wallDisplay() {
  const created = await admin('POST', '/displays', { display_name: 'wall' });
  const code = await admin('POST', `/displays/${created.body.data.id}/pairing-code`, {});
  const paired = await request({}, 'POST', '/displays/pair', { code: code.body.data.code });
  const token = String(paired.headers.get('set-cookie')).split(`${DISPLAY_COOKIE}=`)[1].split(';')[0];
  return (/** @type {string} */ method, /** @type {string} */ path) => request({ Cookie: `${DISPLAY_COOKIE}=${token}` }, method, path);
}

/** @param {string[]} scopes */
async function apiToken(scopes) {
  const res = await admin('POST', '/auth/api-tokens', { name: scopes.join(), subject_user_id: kid.id, scopes });
  assert.equal(res.status, 201);
  return (/** @type {string} */ method, /** @type {string} */ path) => request({ Authorization: `Bearer ${res.body.token}` }, method, path);
}

async function createReward(extra = {}) {
  const res = await admin('POST', '/rewards/catalog', { name: 'Ice cream', cost: 5, ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

const redeem = async (/** @type {any} */ who, /** @type {any} */ reward) => {
  const res = await who.call('POST', '/rewards/redemptions', { catalog_id: reward.id });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
};
const pictureCount = () => db().prepare('SELECT COUNT(*) AS n FROM reward_pictures').get().n;
const bytes = (/** @type {string} */ dataUrl) => Buffer.from(dataUrl.split(',')[1], 'base64');
const listRow = async (/** @type {any} */ who, /** @type {number} */ id) =>
  (await who.call('GET', '/rewards/redemptions?kind=all')).body.data.find((/** @type {any} */ r) => r.id === id);

test('a reward carries its picture as an id and the picture route serves the bytes', async () => {
  const reward = await createReward({ picture_data: PNG });
  assert.ok(Number.isInteger(reward.picture_id));
  for (const path of ['/rewards/catalog', '/rewards/overview']) {
    const res = await kid.call('GET', path);
    assert.ok(!JSON.stringify(res.body).includes('base64'), `${path} carries no picture data`);
  }
  const image = await kid.call('GET', `/rewards/pictures/${reward.picture_id}`);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.equal(image.headers.get('cache-control'), 'no-store');
  assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(image.raw, bytes(PNG));
});

test('a reward without a picture stores and answers none', async () => {
  const before = pictureCount();
  const reward = await createReward({ icon: '🍦' });
  assert.equal(reward.picture_id, null);
  assert.equal((await redeem(kid, reward)).picture_id, null);
  assert.equal(pictureCount(), before);
});

test('a wrong type, a disguised file and an oversized picture are refused', async () => {
  const before = pictureCount();
  const reward = await createReward();
  const html = Buffer.from('<html><script>alert(1)</script></html>').toString('base64');
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
  const refused = {
    svg: `data:image/svg+xml;base64,${svg}`,
    'svg labelled png': `data:image/png;base64,${svg}`,
    'html labelled jpeg': `data:image/jpeg;base64,${html}`,
    'html type': `data:text/html;base64,${html}`,
    'a plain address': 'https://example.org/a.png',
    'too large': `data:image/png;base64,${'A'.repeat(6_990_507)}`,
  };
  for (const [what, picture_data] of Object.entries(refused)) {
    const post = await admin('POST', '/rewards/catalog', { name: what, cost: 5, picture_data });
    assert.equal(post.status, 400, `POST ${what}`);
    const patch = await admin('PATCH', `/rewards/catalog/${reward.id}`, { picture_data });
    assert.equal(patch.status, 400, `PATCH ${what}`);
  }
  assert.equal(pictureCount(), before);
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM reward_catalog WHERE name = 'svg'").get().n, 0);
});

test('an edit that does not name the picture keeps it, null removes it', async () => {
  const reward = await createReward({ picture_data: PNG });
  const renamed = await admin('PATCH', `/rewards/catalog/${reward.id}`, { name: 'Sundae' });
  assert.equal(renamed.body.data.picture_id, reward.picture_id);
  const before = pictureCount();
  const removed = await admin('PATCH', `/rewards/catalog/${reward.id}`, { picture_data: null });
  assert.equal(removed.body.data.picture_id, null);
  assert.equal(pictureCount(), before - 1, 'nothing pointed at it any more');
});

test('after replacing the picture and deleting the reward the redemption shows the old one', async () => {
  const reward = await createReward({ picture_data: PNG });
  const redemption = await redeem(kid, reward);
  assert.equal(redemption.picture_id, reward.picture_id);

  const changed = await admin('PATCH', `/rewards/catalog/${reward.id}`, { picture_data: PNG_2 });
  assert.notEqual(changed.body.data.picture_id, reward.picture_id, 'a new picture is a new row');
  assert.equal((await admin('DELETE', `/rewards/catalog/${reward.id}`)).status, 200);

  const row = await listRow(kid, redemption.id);
  assert.equal(row.picture_id, redemption.picture_id);
  assert.deepEqual((await kid.call('GET', `/rewards/pictures/${row.picture_id}`)).raw, bytes(PNG));
  assert.equal((await kid.call('GET', `/rewards/pictures/${changed.body.data.picture_id}`)).status, 404,
    'the replacement went with the reward');
});

test('a decision and its undo leave the picture alone', async () => {
  const reward = await createReward({ picture_data: PNG });
  const redemption = await redeem(kid, reward);
  await admin('PATCH', `/rewards/catalog/${reward.id}`, { picture_data: null });
  for (const action of ['reject', 'reopen', 'fulfill', 'reopen']) {
    const res = await admin('PATCH', `/rewards/redemptions/${redemption.id}`, { action });
    assert.equal(res.status, 200, action);
    assert.equal(res.body.data.picture_id, redemption.picture_id, action);
  }
  assert.equal((await kid.call('GET', `/rewards/pictures/${redemption.picture_id}`)).status, 200);
});

test('many redemptions share one picture and the list does not carry it', async () => {
  const big = `data:image/png;base64,${bytes(PNG).toString('base64')}${'A'.repeat(200_000)}`;
  const reward = await createReward({ cost: 1, picture_data: big });
  const before = pictureCount();
  for (let i = 0; i < 25; i += 1) await redeem(kid, reward);
  assert.equal(pictureCount(), before);
  const list = await kid.call('GET', '/rewards/redemptions?kind=all');
  assert.ok(list.raw.length < 30_000, `${list.raw.length} bytes`);
});

test('a money request carries no picture', async () => {
  assert.equal((await admin('POST', '/rewards/money/accounts', { user_id: kid.id, currency: 'EUR' })).status, 201);
  const res = await kid.call('POST', '/rewards/redemptions', { kind: 'deposit', amount: '1.00' });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal((await listRow(kid, res.body.data.id)).picture_id, null);
});

test('who may read a picture', async () => {
  const offered = await createReward({ picture_data: PNG });
  const retired = await createReward({ picture_data: PNG });
  const siblings = await redeem(sibling, retired);
  await admin('PATCH', `/rewards/catalog/${retired.id}`, { is_active: false });
  const own = await createReward({ picture_data: PNG });
  await redeem(kid, own);
  await admin('PATCH', `/rewards/catalog/${own.id}`, { is_active: false });
  const wall = await wallDisplay();
  const scoped = await apiToken(['rewards:read']);
  const unscoped = await apiToken(['tasks:read']);
  const get = (/** @type {any} */ call, /** @type {number} */ id) =>
    call('GET', `/rewards/pictures/${id}`).then((/** @type {any} */ r) => r.status);

  assert.equal(await get(kid.call, offered.picture_id), 200, 'a child reads an offered reward');
  assert.equal(await get(wall, offered.picture_id), 200, 'the wall display too');
  assert.equal(await get(scoped, offered.picture_id), 200);
  assert.equal(await get(outsider.call, offered.picture_id), 403, 'no rewards module');
  assert.equal(await get(guest.call, offered.picture_id), 403, 'split guest');
  assert.equal(await get(unscoped, offered.picture_id), 403, 'token without the scope');
  assert.equal((await request({}, 'GET', `/rewards/pictures/${offered.picture_id}`)).status, 401);

  // Retired reward, asked for only by the sibling.
  assert.equal(siblings.picture_id, retired.picture_id);
  assert.equal(await get(admin, retired.picture_id), 200);
  assert.equal(await get(sibling.call, retired.picture_id), 200);
  assert.equal(await get(kid.call, retired.picture_id), 404);
  assert.equal(await get(wall, retired.picture_id), 404);
  // Retired reward the child asked for: their request still shows it.
  assert.equal(await get(kid.call, own.picture_id), 200);
  assert.equal(await get(kid.call, 999999), 404);
});

test('a backup carries the pictures and a restore brings them back', async () => {
  const reward = await createReward({ picture_data: PNG_2 });
  const dump = await admin('GET', '/backup/database');
  assert.equal(dump.status, 200);
  await admin('DELETE', `/rewards/catalog/${reward.id}`);
  assert.equal((await admin('GET', `/rewards/pictures/${reward.picture_id}`)).status, 404);
  const restored = await fetch(`${BASE}/api/v1/backup/restore`, {
    method: 'POST',
    headers: { ...adminHeaders, 'Content-Type': 'application/octet-stream' },
    body: dump.raw,
  });
  assert.equal(restored.status, 200, await restored.text());
  const fresh = await session('admin', 'adminpass123');
  const image = await request(fresh, 'GET', `/rewards/pictures/${reward.picture_id}`);
  assert.equal(image.status, 200);
  assert.deepEqual(image.raw, bytes(PNG_2));
  Object.assign(adminHeaders, fresh);
});

test('removing an account keeps the history with its picture; a deleted request row releases it', async () => {
  const leaver = await member('leaver');
  await admin('PUT', `/rewards/participants/${leaver.id}`, { enabled: true });
  await admin('POST', '/rewards/bonus', { user_id: leaver.id, delta: 100 });
  const reward = await createReward({ picture_data: PNG });
  const redemption = await redeem(leaver, reward);
  await admin('DELETE', `/rewards/catalog/${reward.id}`);
  const gone = await admin('DELETE', `/auth/users/${leaver.id}`);
  assert.ok(gone.status < 300, `${gone.status} ${JSON.stringify(gone.body)}`);
  assert.equal((await admin('GET', `/rewards/pictures/${redemption.picture_id}`)).status, 200);
  // The cascade a row removal would take (ON DELETE CASCADE on user_id).
  const before = pictureCount();
  db().prepare('DELETE FROM reward_redemptions WHERE id = ?').run(redemption.id);
  assert.equal(pictureCount(), before - 1);
});
