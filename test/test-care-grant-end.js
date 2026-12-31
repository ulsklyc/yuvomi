/**
 * Test: a care grant that ends on its own (#1762)
 *
 * Purpose: from the stored moment on a grant opens nothing, on every path that asks
 *          for one, without any job having run: the questions of server/authorize/,
 *          the health routes (read and write), fasting, the exports, the change
 *          feed, the overview, the search, the medication run, the prevention
 *          reminders and their delivery. A grant without an end stays as it was,
 *          and what the caregiver wrote stays. Then the admin routes that set,
 *          change, clear and show the end.
 *
 *          The rule asks SQLite's clock, so the end is set against real time: an
 *          hour ahead for "held", and the running second for the exact moment.
 *
 *          The last test is a guard: a new query on health_care_grants outside
 *          server/authorize/care.ts, or one in it without the active rule, fails.
 *
 * Run: npm run test:care-grant-end
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import test from 'node:test';
import { createHealthApp } from './health-app.js';

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = 'care-grant-end-test-secret-32chars!';
process.env.LOG_LEVEL = 'error';

const { get } = await import('../server/db.js');
const care = await import('../server/authorize/index.ts');
const db = get();

/** A day of records; every one of them lies in the past. */
const DAY = '2026-06-15';
const stamp = (/** @type {number} */ ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
/** An end an hour ahead: the grant is held. */
const LATER = () => stamp(Date.now() + 3_600_000);
/** The end moment itself: the second SQLite's clock stands in. */
const NOW = () => stamp(Date.now());

let seq = 0;
/** @returns {number} */
function seedUser(role = 'member') {
  seq += 1;
  return Number(db.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role, family_role)
    VALUES (?, ?, 'x', '#007AFF', ?, 'parent')
  `).run(`ends-${seq}`, `Ends ${seq}`, role).lastInsertRowid);
}

/** @param {number} subject @param {number} carer @param {string | null} endsAt */
function grant(subject, carer, endsAt = null) {
  db.prepare(`INSERT OR REPLACE INTO health_care_grants (subject_id, caregiver_id, ends_at) VALUES (?, ?, ?)`)
    .run(subject, carer, endsAt);
}

db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('household_timezone', 'Europe/Berlin')").run();

const admin = seedUser('admin');
const child = seedUser();
const sitter = seedUser();
for (const id of [child, sitter]) {
  db.prepare("INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access) VALUES ('user', ?, 'capability', 'health_use_fasting', 'allow')")
    .run(String(id));
}
grant(child, sitter, LATER());

let viewer = child;
const auth = (/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
  const role = viewer === admin ? 'admin' : 'member';
  req.authUserId = viewer;
  req.authRole = role;
  req.session = { userId: viewer, role };
  next();
};
const { default: dashboard } = await import('../server/routes/dashboard.js');
const { default: search } = await import('../server/routes/search.js');
const { default: reminders } = await import('../server/routes/reminders.js');
const app = await createHealthApp({
  auth,
  after: [['/api/v1/dashboard', dashboard], ['/api/v1/search', search], ['/api/v1/reminders', reminders]],
});
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}/api/v1`;
test.after(() => { server.close(); db.close(); });

/** @param {number} as @param {string} method @param {string} path @param {unknown} [body] */
async function call(as, method, path, body) {
  viewer = as;
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* CSV */ }
  return { status: response.status, body: json, text };
}

/** Run `fn` with the sitter's grant held. @param {() => any} fn */
async function before(fn) { grant(child, sitter, LATER()); return fn(); }
/** Run `fn` with the grant ending in this very second. @param {() => any} fn */
async function atEnd(fn) {
  grant(child, sitter, NOW());
  try { return await fn(); } finally { grant(child, sitter, LATER()); }
}

/** @param {string} path @param {unknown} body */
async function seed(path, body) {
  const r = await call(child, 'POST', `/health${path}`, body);
  assert.equal(r.status, 201, `${path}: ${r.text}`);
  return r.body.data.id;
}

// The child's private data, one row of every kind.
const vital = await seed('/vitals', { type: 'weight', value_num: 20, measured_at: `${DAY}T08:00` });
const activity = await seed('/activities', { type: 'swim', performed_at: `${DAY}T09:00`, note: 'zebrafish pool' });
const med = await seed('/medications', { name: 'Zebrafish syrup', stock_qty: 20 });
const schedule = await seed(`/medications/${med}/schedules`, { time_of_day: '08:00', dose_qty: 1 });
const log = await seed(`/medications/${med}/logs`, { status: 'pending', scheduled_at: `${DAY}T12:00` });
const lab = await seed('/labs', { report_date: DAY, title: 'Blood' });
const result = await seed(`/labs/${lab}/results`, { analyte: 'Iron', value_num: 1 });
const type = Number(db.prepare("INSERT INTO health_prevention_types (name, kind, default_interval_months) VALUES ('Zebrafish shot', 'vaccination', 12)")
  .run().lastInsertRowid);
const record = await seed('/prevention/records', { type_id: type, name: 'Zebrafish checkup', given_on: '2026-01-01', interval_months: 12 });
const meal = await seed('/nutrition/entries', { consumed_at: `${DAY}T07:00`, title: 'Porridge', energy_kcal: 200 });
const fast = await seed('/fasting', { start_at: '2026-06-14T08:00:00Z', end_at: '2026-06-14T12:00:00Z', start_tzid: 'UTC', acknowledge_safety: true });

test('the questions of server/authorize: held until the moment, gone from it on', async () => {
  const ask = () => ({
    has: care.hasCareGrant(db, sitter, child),
    write: care.canWriteFor(db, sitter, child),
    cared: care.caredForIds(db, sitter),
    carers: care.caregiversOf(db, child),
    readable: care.healthRowReadable(db, { user_id: child, visibility: 'private' }, sitter),
    rows: care.readableRows(db, [{ visibility: 'private' }], sitter, child).length,
    fasting: care.fastingVisibleFilter(db, sitter, child),
  });
  assert.deepEqual(await before(ask), {
    has: true, write: true, cared: [child], carers: [sitter], readable: true, rows: 1, fasting: 'user_id = ?',
  });
  const ended = { has: false, write: false, cared: [], carers: [], readable: false, rows: 0, fasting: "user_id = ? AND visibility = 'family'" };
  assert.deepEqual(await atEnd(ask), ended);
  grant(child, sitter, stamp(Date.now() - 86_400_000));
  assert.deepEqual(ask(), ended);
  grant(child, sitter, LATER());
});

test('the row fragments: held until the moment, gone from it on', async () => {
  const ids = () => [
    care.careAwareClause('m', sitter, null),
    care.careAwareClause('m', sitter, child),
    care.writableClause('m', sitter),
    care.readableClause('m', sitter),
  ].map((c) => db.prepare(`SELECT COUNT(*) AS n FROM medications m WHERE ${c.sql}`).get(...c.params).n);
  assert.deepEqual(await before(ids), [1, 1, 1, 1]);
  assert.deepEqual(await atEnd(ids), [0, 0, 0, 0]);
  const childRow = () => care.writableChild(db,
    'SELECT s.* FROM medication_schedules s JOIN medications m ON m.id = s.medication_id WHERE s.id = ?', 'm', schedule, sitter);
  assert.ok(await before(childRow));
  assert.equal(await atEnd(childRow), null);
});

const q = `?user_id=${child}`;
/** Every health read of another person's private data, and how many of her rows an answer holds. */
/** @type {[string, (r: any) => number][]} */
const READS = [
  [`/health/caregivers/me`, (r) => r.body.data.length],
  [`/health/vitals${q}`, (r) => r.body.data.length],
  [`/health/activities${q}`, (r) => r.body.data.length],
  [`/health/medications${q}`, (r) => r.body.data.length],
  [`/health/medications/${med}/schedules`, (r) => r.body?.data?.length ?? 0],
  [`/health/medications/${med}/logs`, (r) => r.body?.data?.length ?? 0],
  [`/health/logs${q}`, (r) => r.body.data.length],
  [`/health/labs${q}`, (r) => r.body.data.length],
  [`/health/labs/${lab}`, (r) => (r.body?.data ? 1 : 0)],
  [`/health/prevention/records${q}`, (r) => r.body.data.length],
  [`/health/prevention/due${q}`, (r) => r.body.data.length],
  [`/health/nutrition/entries${q}&from=${DAY}&to=${DAY}`, (r) => r.body?.data?.length ?? 0],
  [`/health/nutrition/summary${q}&date=${DAY}`, (r) => r.body?.data?.entry_count ?? r.body?.data?.entryCount ?? 0],
  [`/health/fasting/history${q}`, (r) => r.body.data.length],
  [`/health/fasting/state${q}`, (r) => r.body.data.history.length],
  [`/health/fasting/stats${q}`, (r) => r.body.data.allTime.count],
  [`/health/fasting${q}`, (r) => r.body?.data?.history?.length ?? r.body?.data?.length ?? 0],
  [`/health/export/vitals${q}`, (r) => csvRows(r)],
  [`/health/export/activities${q}`, (r) => csvRows(r)],
  [`/health/export/labs${q}`, (r) => csvRows(r)],
  [`/health/export/nutrition${q}`, (r) => csvRows(r)],
  [`/health/export/meds-logs${q}`, (r) => csvRows(r)],
  [`/health/export/fasting${q}`, (r) => csvRows(r)],
  [`/health/summary${q}`, (r) => ['vitals', 'medications', 'prevention_due', 'labs', 'activities']
    .reduce((n, area) => n + (r.body?.data?.[area]?.data?.length ?? r.body?.data?.[area]?.length ?? 0), 0)],
];
const csvRows = (/** @type {{ status: number, text: string }} */ r) => (r.status === 200 ? r.text.trim().split('\n').length - 1 : 0);

for (const [path, count] of READS) {
  test(`read ${path}: the data until the moment, nothing from it on`, async () => {
    const open = /** @type {any} */ (await before(() => call(sitter, 'GET', path)));
    assert.equal(open.status, 200, open.text);
    assert.ok(count(open) > 0, `held before the end: ${open.text}`);
    const shut = /** @type {any} */ (await atEnd(() => call(sitter, 'GET', path)));
    assert.ok([200, 403, 404].includes(shut.status), shut.text);
    if (shut.status === 200) assert.equal(count(shut), 0, `gone at the end: ${shut.text}`);
  });
}

/** Every health write for another person. */
/** @type {[string, string, unknown?][]} */
const WRITES = [
  ['POST', '/health/vitals', { type: 'weight', value_num: 21, measured_at: `${DAY}T10:00`, user_id: child }],
  ['PATCH', `/health/vitals/${vital}`, { note: 'x' }],
  ['DELETE', `/health/vitals/${vital}`],
  ['POST', '/health/activities', { type: 'run', performed_at: `${DAY}T10:00`, user_id: child }],
  ['PATCH', `/health/activities/${activity}`, { note: 'zebrafish pool' }],
  ['DELETE', `/health/activities/${activity}`],
  ['POST', '/health/medications', { name: 'Zinc', user_id: child }],
  ['PATCH', `/health/medications/${med}`, { notes: 'x' }],
  ['POST', `/health/medications/${med}/schedules`, { time_of_day: '20:00' }],
  ['PATCH', `/health/schedules/${schedule}`, { dose_qty: 1 }],
  ['POST', `/health/medications/${med}/logs`, { status: 'taken' }],
  ['POST', `/health/logs/${log}/take`, {}],
  ['POST', `/health/logs/${log}/undo`, {}],
  ['POST', `/health/logs/${log}/skip`, {}],
  ['PATCH', `/health/logs/${log}`, { status: 'pending' }],
  ['DELETE', `/health/logs/${log}`],
  ['DELETE', `/health/schedules/${schedule}`],
  ['DELETE', `/health/medications/${med}`],
  ['POST', '/health/labs', { report_date: DAY, title: 'Urine', user_id: child }],
  ['PATCH', `/health/labs/${lab}`, { title: 'Blood' }],
  ['POST', `/health/labs/${lab}/results`, { analyte: 'Zinc', value_num: 2 }],
  ['PATCH', `/health/results/${result}`, { value_num: 2 }],
  ['DELETE', `/health/results/${result}`],
  ['DELETE', `/health/labs/${lab}`],
  ['POST', '/health/prevention/records', { name: 'Eyes', given_on: '2027-01-01', user_id: child }],
  ['PATCH', `/health/prevention/records/${record}`, { notes: 'x' }],
  ['DELETE', `/health/prevention/records/${record}`],
  ['POST', '/health/nutrition/entries', { consumed_at: `${DAY}T11:00`, title: 'Apple', user_id: child }],
  ['PATCH', `/health/nutrition/entries/${meal}`, { title: 'Porridge' }],
  ['DELETE', `/health/nutrition/entries/${meal}`],
  ['POST', '/health/fasting', { start_at: '2026-06-13T08:00:00Z', end_at: '2026-06-13T09:00:00Z', start_tzid: 'UTC', user_id: child }],
  ['PATCH', `/health/fasting/${fast}`, { expected_revision: 1, note: 'x' }],
  ['DELETE', `/health/fasting/${fast}`, { expected_revision: 2 }],
];

test('what the caregiver wrote while the grant was held stays with her', async () => {
  const written = /** @type {any} */ (await before(() => call(sitter, 'POST', '/health/activities',
    { type: 'walk', performed_at: `${DAY}T15:00`, user_id: child })));
  assert.equal(written.status, 201, written.text);
  const id = written.body.data.id;
  const hers = /** @type {any} */ (await atEnd(() => call(child, 'GET', '/health/activities')));
  assert.ok(hers.body.data.some((/** @type {any} */ row) => row.id === id));
  db.prepare('DELETE FROM health_activities WHERE id = ?').run(id);
});

test('write: every request is refused at the moment and leaves her data as it was', async () => {
  const snapshot = () => JSON.stringify(['health_vitals', 'health_activities', 'medications', 'medication_schedules', 'medication_logs',
    'health_lab_reports', 'health_lab_results', 'health_prevention_records', 'health_nutrition_entries', 'health_fasts']
    .map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()));
  const stored = snapshot();
  await atEnd(async () => {
    for (const [method, path, body] of WRITES) {
      const res = await call(sitter, method, path, body);
      assert.ok([403, 404].includes(res.status), `${method} ${path}: ${res.status} ${res.text}`);
    }
  });
  assert.equal(snapshot(), stored);
});

test('change feed: a position from before the end asks for a full sweep, which holds nothing of hers', async () => {
  const since = stamp(Date.now() - 86_400_000);
  const first = await call(sitter, 'GET', `/health/vitals${q}&updated_since=${since}`);
  assert.equal(first.status, 200, first.text);
  assert.ok(first.body.data.length > 0);
  grant(child, sitter, NOW());
  try {
    const next = await call(sitter, 'GET', `/health/vitals${q}&cursor=${first.body.next_cursor}`);
    assert.equal(next.status, 410, next.text);
    assert.deepEqual((await call(sitter, 'GET', `/health/vitals${q}&updated_since=${since}`)).body.data, []);
  } finally {
    grant(child, sitter, LATER());
  }
});

test('overview and search: her doses and hits until the moment only', async () => {
  const cared = (/** @type {any} */ r) => r.body.health.caredFor.length;
  assert.equal(cared(await before(() => call(sitter, 'GET', '/dashboard'))), 1);
  assert.equal(cared(await atEnd(() => call(sitter, 'GET', '/dashboard'))), 0);
  const hits = (/** @type {any} */ r) => [r.body.meds?.length ?? 0, r.body.activities?.length ?? 0];
  assert.deepEqual(hits(await before(() => call(sitter, 'GET', '/search?q=zebrafish'))), [1, 1]);
  assert.deepEqual(hits(await atEnd(() => call(sitter, 'GET', '/search?q=zebrafish'))), [0, 0]);
});

test('medication run: a dose due after the end reminds her and not the caregiver', async () => {
  const { processDueMedications } = await import('../server/services/medication-scheduler.js');
  const run = async () => {
    db.prepare('DELETE FROM medication_logs WHERE schedule_id = ? AND id != ?').run(schedule, log);
    const pushed = /** @type {number[]} */ ([]);
    await processDueMedications(db, /** @type {any} */ ({
      now: new Date(`${DAY}T20:00:00Z`),
      pushService: { async sendPushToUser(/** @type {unknown} */ _db, /** @type {number} */ userId) { pushed.push(userId); return 1; } },
      channelStore: { listEnabledChannelsForUser: () => [] },
    }));
    return pushed;
  };
  assert.deepEqual(await before(run), [child, sitter]);
  assert.deepEqual(await atEnd(run), [child]);
});

test('a grant without an end is held, and one whose end lies ahead too', () => {
  const carer = seedUser();
  grant(child, carer);
  assert.equal(care.hasCareGrant(db, carer, child), true);
  grant(child, carer, '2099-01-01T00:00:00Z');
  assert.equal(care.hasCareGrant(db, carer, child), true);
  grant(child, carer);
});

// ── Reminders ──────────────────────────────────────────────────────────────────

test('prevention reminders: the row the caregiver already has is hidden and not sent once the grant ended', async () => {
  const { syncPreventionRemindersForSubject } = await import('../server/services/prevention-reminders.js');
  const { processDueNotifications } = await import('../server/services/notifications.js');
  const kid = seedUser();
  const carer = seedUser();
  grant(kid, carer, LATER());
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES (?, '1')").run(`health_prevention_notify_caregivers:user:${kid}`);
  const rec = Number(db.prepare(`
    INSERT INTO health_prevention_records (user_id, type_id, name, given_on, interval_months, visibility, created_by)
    VALUES (?, ?, 'Zebrafish shot', '2020-01-01', 12, 'private', ?)
  `).run(kid, type, kid).lastInsertRowid);
  syncPreventionRemindersForSubject(db, kid);
  const reads = async () => {
    const pending = await call(carer, 'GET', '/reminders/pending');
    const all = await call(carer, 'GET', `/reminders/all?entity_type=health_prevention_due&entity_id=${rec}`);
    const one = await call(carer, 'GET', `/reminders?entity_type=health_prevention_due&entity_id=${rec}`);
    return [pending.body.data.length, all.body.data.length, one.body.data ? 1 : 0];
  };
  assert.deepEqual(await reads(), [1, 1, 1]);

  // The exact moment is this second; no sync has run since.
  grant(kid, carer, NOW());
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reminders WHERE created_by = ?').get(carer).n, 1, 'the row is still there');
  assert.deepEqual(await reads(), [0, 0, 0]);
  assert.equal((await call(kid, 'GET', '/reminders/pending')).body.data.length, 1, 'her own reminder stays');

  for (const id of [kid, carer]) {
    db.prepare("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, ?, 'k', 'a')")
      .run(id, `https://push.invalid/${id}`);
  }
  const pushed = /** @type {number[]} */ ([]);
  await processDueNotifications(db, /** @type {any} */ ({
    pushService: { async sendPushToUser(/** @type {unknown} */ _db, /** @type {number} */ userId) { pushed.push(userId); return 1; } },
    channelStore: { listEnabledChannelsForUser: () => [] },
  }));
  assert.equal(pushed.includes(carer), false, 'nothing to the caregiver');
  assert.equal(pushed.includes(kid), true);
  syncPreventionRemindersForSubject(db, kid);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reminders WHERE created_by = ?').get(carer).n, 0);
});

// ── Admin routes ───────────────────────────────────────────────────────────────

test('admin: set, keep, change, clear and show the end', async () => {
  const kid = seedUser();
  const a = seedUser();
  const b = seedUser();
  const put = (/** @type {unknown} */ body) => call(admin, 'PUT', `/health/caregivers/${kid}`, body);
  const list = async () => (await call(admin, 'GET', '/health/caregivers')).body;
  const ends = async () => ((await list()).ends ?? []).filter((/** @type {any} */ e) => e.subject_id === kid)
    .map((/** @type {any} */ e) => [e.caregiver_id, e.ends_at, e.ended]);

  assert.equal((await put({ caregiver_ids: [a, b], ends_at: { [a]: '2099-03-01T20:00:00+01:00' } })).status, 200);
  assert.deepEqual(await ends(), [[a, '2099-03-01T19:00:00Z', false]]);

  // A client that knows no end sends the list alone: nothing changes.
  assert.equal((await put({ caregiver_ids: [a, b] })).status, 200);
  assert.deepEqual(await ends(), [[a, '2099-03-01T19:00:00Z', false]]);

  // An end in the past is stored and shown as ended, and stays so under the same list.
  assert.equal((await put({ caregiver_ids: [a, b], ends_at: { [b]: '2020-01-01T00:00:00Z' } })).status, 200);
  assert.equal((await put({ caregiver_ids: [a, b] })).status, 200);
  assert.deepEqual(await ends(), [[a, '2099-03-01T19:00:00Z', false], [b, '2020-01-01T00:00:00Z', true]]);
  assert.deepEqual((await list()).data[kid], [a, b], 'the list still names every grant');
  assert.equal(care.hasCareGrant(db, b, kid), false);

  assert.equal((await put({ caregiver_ids: [a, b], ends_at: { [a]: null, [b]: '2099-01-01T00:00:00.500Z' } })).status, 200);
  assert.deepEqual(await ends(), [[b, '2099-01-01T00:00:00Z', false]]);

  // Ending at once is taking the person off the list, as before.
  assert.equal((await put({ caregiver_ids: [] })).status, 200);
  assert.deepEqual(await ends(), []);
  assert.equal(care.hasCareGrant(db, a, kid), false);
});

test('admin: an end without a zone or that is no date is refused and nothing is written', async () => {
  const kid = seedUser();
  const a = seedUser();
  grant(kid, a, '2099-01-01T00:00:00Z');
  assert.equal((await call(admin, 'PUT', `/health/caregivers/${kid}`, { caregiver_ids: [a], ends_at: [] })).status, 400);
  for (const value of ['2099-01-01T00:00', '2099-01-01', 'soon', '', '2099-02-30T10:00:00Z', 5]) {
    const res = await call(admin, 'PUT', `/health/caregivers/${kid}`, { caregiver_ids: [a], ends_at: { [a]: value } });
    assert.equal(res.status, 400, `${JSON.stringify(value)}: ${res.text}`);
  }
  assert.equal(db.prepare('SELECT ends_at FROM health_care_grants WHERE subject_id = ?').get(kid).ends_at, '2099-01-01T00:00:00Z');
  const member = await call(sitter, 'PUT', `/health/caregivers/${kid}`, { caregiver_ids: [a], ends_at: { [a]: null } });
  assert.equal(member.status, 403);
});

test('admin: nobody gets a longer grant on the data of a deactivated account', async () => {
  const kid = seedUser();
  const a = seedUser();
  const b = seedUser();
  grant(kid, a, '2099-01-01T00:00:00Z');
  grant(kid, b, '2020-01-01T00:00:00Z');
  db.prepare("UPDATE users SET deactivated_at = '2027-01-01T00:00:00Z' WHERE id = ?").run(kid);
  const put = (/** @type {unknown} */ endsAt) => call(admin, 'PUT', `/health/caregivers/${kid}`, { caregiver_ids: [a, b], ends_at: endsAt });
  for (const wider of [{ [a]: null }, { [a]: '2099-01-02T00:00:00Z' }, { [b]: null }, { [b]: '2099-01-01T00:00:00Z' }]) {
    const res = await put(wider);
    assert.equal(res.status, 400, JSON.stringify(wider));
    assert.equal(res.body.reason, 'account_deactivated');
  }
  assert.equal((await put({ [a]: '2099-01-01T00:00:00Z', [b]: '2020-01-01T00:00:00Z' })).status, 200, 'the record sent back unchanged');
  assert.equal((await put({ [a]: '2098-01-01T00:00:00Z' })).status, 200, 'shortening');
});

// ── Guard ──────────────────────────────────────────────────────────────────────

test('guard: health_care_grants is read in care.ts alone, and there only under the active rule', () => {
  const root = new URL('../server/', import.meta.url);
  const sources = readdirSync(root, { recursive: true })
    .map(String)
    .filter((file) => /\.(js|ts)$/.test(file) && !file.startsWith('migrations/'));
  const uses = (/** @type {string} */ text) => text.match(/\b(?:FROM|JOIN|INTO|UPDATE)\s+health_care_grants\b/gi) ?? [];

  const elsewhere = sources.filter((file) => file !== 'authorize/care.ts')
    .flatMap((file) => uses(readFileSync(new URL(file, root), 'utf8')).map((use) => `${file}: ${use}`));
  // Removing an account takes its grants along; that opens nothing.
  assert.deepEqual(elsewhere, ['services/user-removal.js: FROM health_care_grants']);
  assert.match(readFileSync(new URL('services/user-removal.js', root), 'utf8'), /DELETE FROM health_care_grants/);

  const code = readFileSync(new URL('authorize/care.ts', root), 'utf8')
    .replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
  // Every literal that names the table carries the rule, or is one of the three
  // that only write the list: what is stored, its removal, its new rows.
  const unruled = (code.match(/'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/g) ?? [])
    .filter((literal) => literal.includes('health_care_grants') && !literal.includes('${ACTIVE_GRANT}'))
    .map((literal) => literal.slice(1, -1).replace(/\s+/g, ' ').trim());
  assert.deepEqual(unruled, [
    'SELECT caregiver_id, ends_at FROM health_care_grants WHERE subject_id = ?',
    'INSERT INTO health_care_grants (subject_id, caregiver_id, ends_at) VALUES (?, ?, ?)',
    'DELETE FROM health_care_grants WHERE subject_id = ?',
  ]);
});

// ── What the member dialog sends ───────────────────────────────────────────────

test('dialog: the household clock to an instant, over both clock changes', async () => {
  const { careEndInstant } = await import('../public/settings/pages/admin-family/care-ends.ts');
  assert.equal(careEndInstant('2027-06-15T20:00', 'Europe/Berlin'), '2027-06-15T18:00:00Z');
  assert.equal(careEndInstant('2027-12-15T20:00', 'Europe/Berlin'), '2027-12-15T19:00:00Z');
  // 02:30 happens twice on 31 October 2027: the first one, so access ends the earlier.
  assert.equal(careEndInstant('2027-10-31T02:30', 'Europe/Berlin'), '2027-10-31T00:30:00Z');
  // 02:30 does not happen on 28 March 2027: after the gap (03:30 summer time).
  assert.equal(careEndInstant('2027-03-28T02:30', 'Europe/Berlin'), '2027-03-28T01:30:00Z');
});

test('dialog: an untouched end goes back as stored, without an end only the caregivers are sent', async () => {
  const { careChange, careEndInstant } = await import('../public/settings/pages/admin-family/care-ends.ts');
  const { setDisplayTimeZone } = await import('../public/shared/timezone.ts');
  setDisplayTimeZone('Europe/Berlin');
  // The second 02:30 of the night the clock goes back: the field cannot tell it from the first.
  const stored = '2027-10-31T01:30:00Z';
  const loaded = { ids: [2, 3], ends: new Map([[2, { ends_at: stored, ended: false }]]) };
  const field = (/** @type {number} */ id, /** @type {string} */ value, typed = value !== '') => ({ id, value, typed });
  const same = [field(2, '2027-10-31T02:30'), field(3, ''), field(4, '2099-01-01T10:00')];
  assert.deepEqual(careChange(loaded, [2, 3], same), { body: { caregiver_ids: [2, 3], ends_at: { 2: stored } } });
  assert.deepEqual(careChange(loaded, [3], same), { body: { caregiver_ids: [3] } }, 'no end among the chosen: as before');
  assert.deepEqual(careChange(loaded, [2], same), { body: { caregiver_ids: [2], ends_at: { 2: stored } } });
  assert.deepEqual(careChange(loaded, [2, 3], [field(2, ''), field(3, '')]),
    { body: { caregiver_ids: [2, 3], ends_at: { 2: null } } }, 'emptied: the end is taken away');
  assert.deepEqual(careChange(loaded, [2, 3], [field(2, '2027-10-31T02:30'), field(3, '2027-06-15T20:00')]),
    { body: { caregiver_ids: [2, 3], ends_at: { 2: stored, 3: careEndInstant('2027-06-15T20:00') } } });
  // Half a value never becomes "no end".
  assert.deepEqual(careChange(loaded, [2, 3], [field(2, '2027-10-31')]), { incomplete: 2 });
  assert.deepEqual(careChange(loaded, [2, 3], [field(3, '', true)]), { incomplete: 3 });
});
