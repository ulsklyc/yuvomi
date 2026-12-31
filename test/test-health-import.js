/**
 * Module: Health batch import test (#4155)
 * Purpose: a bridge sends vitals and activities in batches, any number of times,
 *          and gets each sample once, per person. Also: a batch with one record
 *          the server does not take writes nothing, and the single-record POST
 *          routes take no external identity.
 * Run: npm run test:health-import
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import test, { after } from 'node:test';
import { createHealthApp } from './health-app.js';
import { tempDir } from './tmp-dir.js';

const dir = tempDir('yuvomi-health-import-');
process.env.DB_PATH = path.join(dir, 'import.db');
delete process.env.DB_ENCRYPTION_KEY;

const dbModule = await import('../server/db.js');
dbModule.init();
const db = () => dbModule.get();

const addUser = (/** @type {string} */ name) => Number(db().prepare(`INSERT INTO users (username, display_name, password_hash, role)
  VALUES (?, ?, '$2b$12$x', 'member')`).run(name, name).lastInsertRowid);
const alice = addUser('alice');
const bob = addUser('bob');
const carol = addUser('carol');

// Carol may record entries for Alice (#584).
db().prepare('INSERT INTO health_care_grants (subject_id, caregiver_id) VALUES (?, ?)').run(alice, carol);
// Alice defaults weight and activities to 'family' (#958).
db().prepare("INSERT INTO health_visibility_defaults (user_id, scope_key, visibility) VALUES (?, 'vital:weight', 'family')").run(alice);
db().prepare("INSERT INTO health_visibility_defaults (user_id, scope_key, visibility) VALUES (?, 'activities', 'family')").run(alice);

let viewer = alice;
const app = await createHealthApp({
  jsonLimit: '10mb',
  auth: (/** @type {any} */ req, /** @type {unknown} */ _res, /** @type {() => void} */ next) => {
    req.authUserId = viewer;
    req.authRole = 'member';
    req.session = { userId: viewer, role: 'member' };
    next();
  },
});
const server = http.createServer(app);
await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
const base = `http://127.0.0.1:${port}/api/v1/health`;
after(() => {
  server.close();
  dbModule.closeForShutdown(Date.now() + 5000);
});

/**
 * @param {number} as
 * @param {string} method
 * @param {string} url
 * @param {unknown} [body]
 */
async function call(as, method, url, body) {
  viewer = as;
  const res = await fetch(`${base}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

function wipe() {
  db().exec('DELETE FROM health_vitals; DELETE FROM health_activities; DELETE FROM health_changes;');
}

const weight = (/** @type {string} */ external_id, /** @type {Record<string, unknown>} */ extra = {}) => ({
  external_source: 'apple-health', external_id, type: 'weight', value_num: 70, unit: 'kg', measured_at: '2026-12-29T08:00', ...extra,
});
const walk = (/** @type {string} */ external_id, /** @type {Record<string, unknown>} */ extra = {}) => ({
  external_source: 'garmin', external_id, type: 'walk', performed_at: '2026-12-29T07:00', ...extra,
});
const importVitals = (/** @type {number} */ as, /** @type {unknown[]} */ records, /** @type {Record<string, unknown>} */ extra = {}) =>
  call(as, 'POST', '/vitals/import', { records, ...extra });
const importActivities = (/** @type {number} */ as, /** @type {unknown[]} */ records, /** @type {Record<string, unknown>} */ extra = {}) =>
  call(as, 'POST', '/activities/import', { records, ...extra });
const count = (/** @type {string} */ table) => db().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const vital = (/** @type {number} */ id) => db().prepare('SELECT * FROM health_vitals WHERE id = ?').get(id);

test('a batch sent again creates nothing and keeps the stored values, also after a manual edit', async () => {
  wipe();
  const first = await importVitals(alice, [weight('w-1'), weight('w-2', { value_num: 71 })]);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.deepEqual([first.body.data.created, first.body.data.skipped], [2, 0]);
  const [a, b] = first.body.data.results.map((/** @type {any} */ r) => r.id);

  const edit = await call(alice, 'PATCH', `/vitals/${a}`, { value_num: 69, external_source: 'other', external_id: 'other' });
  assert.equal(edit.status, 200);
  assert.deepEqual([edit.body.data.external_source, edit.body.data.external_id], ['apple-health', 'w-1']);
  const again = await importVitals(alice, [weight('w-1', { value_num: 99 }), weight('w-2', { value_num: 99 })]);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.deepEqual(again.body.data, {
    created: 0,
    skipped: 2,
    results: [{ index: 0, status: 'skipped', id: a }, { index: 1, status: 'skipped', id: b }],
  });
  assert.equal(vital(a).value_num, 69);
  assert.equal(vital(b).value_num, 71);
  assert.equal(count('health_vitals'), 2);
});

test('an id twice within one batch is stored once, the first record wins', async () => {
  wipe();
  const res = await importActivities(alice, [walk('a-1', { duration_min: 30 }), walk('a-1', { duration_min: 45 })]);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.deepEqual([res.body.data.created, res.body.data.skipped], [1, 1]);
  const id = res.body.data.results[0].id;
  assert.deepEqual(res.body.data.results[1], { index: 1, status: 'skipped', id });
  const list = await call(alice, 'GET', '/activities');
  assert.equal(list.body.data.length, 1);
  assert.equal(list.body.data[0].duration_min, 30);
  assert.equal(list.body.data[0].visibility, 'family');
  assert.equal(list.body.data[0].external_source, 'garmin');
  assert.equal(list.body.data[0].external_id, 'a-1');
});

test('the identity is per person, source and record kind; rows without one never count', async () => {
  wipe();
  const manual = await call(alice, 'POST', '/vitals', { type: 'weight', value_num: 70, unit: 'kg', measured_at: '2026-12-29T08:00' });
  assert.equal(manual.status, 201);
  for (const [who, record] of /** @type {[number, object][]} */ ([
    [alice, weight('same')],
    [alice, weight('same', { external_source: 'health-connect' })],
    [bob, weight('same')],
  ])) {
    const res = await importVitals(who, [record]);
    assert.equal(res.body.data.created, 1, JSON.stringify(res.body));
  }
  assert.equal(count('health_vitals'), 4);
  const act = await importActivities(alice, [walk('same', { external_source: 'apple-health' })]);
  assert.equal(act.body.data.created, 1);
});

test('two identical uploads at the same time store each sample once', async () => {
  wipe();
  const records = Array.from({ length: 50 }, (_, i) => weight(`p-${i}`));
  const both = await Promise.all([importVitals(alice, records), importVitals(alice, records)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 201]);
  assert.equal(both[0].body.data.created + both[1].body.data.created, 50);
  assert.equal(count('health_vitals'), 50);
});

test('one record the server does not take refuses the whole batch and names it', async () => {
  wipe();
  /** @type {[string, Record<string, unknown>, string | undefined][]} */
  const cases = [
    ['unit', weight('x', { unit: 'furlong' }), 'health_vital_unit_invalid'],
    ['range', weight('x', { type: 'spo2', unit: '%', value_num: 120 }), 'health_vital_out_of_range'],
    ['bp order', weight('x', { type: 'bp', unit: 'mmHg', value_num: 80, value_num2: 120 }), 'health_vital_bp_order'],
    ['blank id', weight('   '), undefined],
    ['calendar date', weight('x', { measured_at: '2026-02-30T08:00Z' }), undefined],
    ['owner on the record', weight('x', { user_id: bob }), undefined],
  ];
  for (const [name, bad, reason] of cases) {
    const res = await importVitals(alice, [weight('ok'), bad]);
    assert.equal(res.status, 400, `${name}: ${JSON.stringify(res.body)}`);
    assert.match(res.body.error, /^records\[1\]: /, name);
    assert.deepEqual(res.body.params, { index: 1 }, name);
    assert.equal(res.body.reason, reason, name);
    assert.equal(count('health_vitals'), 0, name);
  }
  // Refused by the schema, before the route: same outcome.
  for (const bad of [{ ...weight('x'), external_id: undefined }, { ...weight('x'), external_source: undefined }, weight('x', { type: 'steps' })]) {
    const res = await importVitals(alice, [weight('ok'), bad]);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.ok(res.body.fields.some((/** @type {any} */ f) => f.path.startsWith('body/records/1')), JSON.stringify(res.body));
    assert.equal(count('health_vitals'), 0);
  }
  const act = await importActivities(alice, [walk('ok'), walk('x', { type: '   ' })]);
  assert.equal(act.status, 400, JSON.stringify(act.body));
  assert.deepEqual(act.body.params, { index: 1 });
  assert.equal(count('health_activities'), 0);
});

test('timestamps and units are stored as the single-record route stores them', async () => {
  wipe();
  for (const measured_at of ['2026-06-29T08:00:30Z', '2026-06-29T08:00:00+05:30', '2026-06-29T08:00', '2026-06-29']) {
    const sample = { type: 'glucose', value_num: 5.5, unit: 'mmol/L', measured_at };
    const single = await call(alice, 'POST', '/vitals', sample);
    const batch = await importVitals(alice, [{ ...sample, external_source: 's', external_id: measured_at }]);
    assert.equal(batch.status, 201, JSON.stringify(batch.body));
    const stored = vital(batch.body.data.results[0].id);
    assert.equal(stored.measured_at, single.body.data.measured_at);
    assert.equal(stored.unit, single.body.data.unit);
  }
});

test('a caregiver imports for the person, under their identity and default visibility', async () => {
  wipe();
  assert.equal((await importVitals(bob, [weight('c-1')], { user_id: alice })).status, 403);
  assert.equal((await importActivities(bob, [walk('c-1')], { user_id: alice })).status, 403);
  assert.equal(count('health_vitals') + count('health_activities'), 0);

  const byCarol = await importVitals(carol, [weight('c-1')], { user_id: alice });
  assert.equal(byCarol.status, 201, JSON.stringify(byCarol.body));
  const row = vital(byCarol.body.data.results[0].id);
  assert.equal(row.user_id, alice);
  assert.equal(row.visibility, 'family');

  // The sample is Alice's, whoever sends it: her own upload skips it, Carol's own does not.
  assert.equal((await importVitals(alice, [weight('c-1')])).body.data.skipped, 1);
  assert.equal((await importVitals(carol, [weight('c-1')])).body.data.created, 1);
});

test('an empty user_id on a record is no user_id, as in the single create', async () => {
  wipe();
  const res = await importVitals(alice, [weight('n-1', { user_id: null }), weight('n-2', { user_id: '' })]);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.data.created, 2);
});

test('a batch holds 1 to 500 records', async () => {
  wipe();
  const many = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => weight(`n-${i}`));
  assert.equal((await importVitals(alice, [])).status, 400);
  assert.equal((await importVitals(alice, many(501))).status, 400);
  assert.equal((await importActivities(alice, Array.from({ length: 501 }, (_, i) => walk(`n-${i}`)))).status, 400);
  assert.equal(count('health_vitals') + count('health_activities'), 0);
  const full = await importVitals(alice, many(500));
  assert.equal(full.status, 201);
  assert.equal(full.body.data.created, 500);
});

test('a sample deleted in Yuvomi comes back when it is imported again', async () => {
  wipe();
  const id = (await importVitals(alice, [weight('del-1')])).body.data.results[0].id;
  assert.equal((await call(alice, 'DELETE', `/vitals/${id}`)).status, 204);
  const again = await importVitals(alice, [weight('del-1')]);
  assert.equal(again.body.data.created, 1);
  assert.notEqual(again.body.data.results[0].id, id);
});

test('the single-record POST routes take no external identity', async () => {
  wipe();
  for (let i = 0; i < 2; i += 1) {
    const v = await call(alice, 'POST', '/vitals', weight('single'));
    const a = await call(alice, 'POST', '/activities', walk('single'));
    for (const res of [v, a]) {
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.equal(res.body.data.external_source, null);
      assert.equal(res.body.data.external_id, null);
      assert.equal(res.body.duplicate, undefined);
    }
  }
  assert.equal((await call(alice, 'POST', '/vitals', weight('half', { external_id: undefined }))).status, 201);
});

test('the change feed reports an imported record once, with its identity', async () => {
  wipe();
  const since = new Date(Date.now() - 60_000).toISOString().slice(0, 19) + 'Z';
  const res = await importVitals(alice, [weight('feed-1')]);
  const feed = await call(alice, 'GET', `/vitals?updated_since=${since}`);
  assert.equal(feed.status, 200);
  assert.deepEqual(feed.body.data.map((/** @type {any} */ r) => [r.id, r.external_source, r.external_id]),
    [[res.body.data.results[0].id, 'apple-health', 'feed-1']]);
  await importVitals(alice, [weight('feed-1')]);
  const quiet = await call(alice, 'GET', `/vitals?cursor=${feed.body.next_cursor}`);
  assert.deepEqual([quiet.body.data, quiet.body.deleted], [[], []]);
});
