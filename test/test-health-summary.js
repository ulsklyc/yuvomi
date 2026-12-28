/**
 * Module: GET /api/v1/health/summary (#2360)
 * Purpose: the one request for the area list must answer exactly what the area
 *          routes answer, per viewer and per person. It is health data: a row the
 *          summary shows and the area route does not is a leak. So the test is an
 *          equivalence: for every viewer and every `user_id` each area is read
 *          once through its own route and once through the summary. An area route
 *          that answers 200 must stand in the summary with the same data, an area
 *          route that refuses must be missing from it.
 *          The server is the real one (server/index.js), so the module gate, the
 *          token scopes and the care grants are those of the app.
 * Run: node --test test/test-health-summary.js
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { startTestServer } from './server-ready.js';

const { baseUrl } = await startTestServer({
  name: 'health-summary',
  env: { SESSION_SECRET: 'test-health-summary-secret-32-chars!!' },
});
const db = (await import('../server/db.js')).get();

const { todayKey } = await import('../server/utils/timezone.js');
const DAY = todayKey(db);
const AT = `${DAY}T07:30`;
const RANGE = `include=schedules,logs&logs_from=${DAY}T00:00&logs_to=${DAY}T23:59`;

/** Key in the summary -> the area route it stands for, without `user_id`. */
/** @type {Record<string, string>} */
const AREAS = {
  vitals: '/vitals',
  medications: `/medications?${RANGE}`,
  cycle_periods: '/cycle/periods',
  cycle_logs: '/cycle/logs',
  cycle_settings: '/cycle/settings',
  fasting: '/fasting/state',
  prevention_due: '/prevention/due',
  labs: '/labs',
  activities: '/activities',
  nutrition: '/nutrition/summary',
};

let address = 0;
/**
 * @typedef {{ ip: string, headers: Record<string, string> }} Session
 */

/**
 * One address per session: the matrix is more than one address may ask a minute.
 * @param {Session} session
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 * @returns {Promise<{ status: number, body: any, cookies: string[] }>}
 */
async function call(session, method, path, body) {
  const res = await fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers: {
      'X-Forwarded-For': session.ip,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...session.headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  /** @type {any} */
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: res.status, body: parsed, cookies: res.headers.getSetCookie() };
}

const ok = async (/** @type {Session} */ session, /** @type {string} */ method, /** @type {string} */ path, /** @type {unknown} */ body = undefined) => {
  const res = await call(session, method, path, body);
  assert.ok(res.status < 300, `${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};

const nextIp = () => `10.23.60.${++address}`;

/** @param {string} username */
async function login(username) {
  /** @type {Session} */
  const session = { ip: nextIp(), headers: {} };
  const res = await call(session, 'POST', '/auth/login', { username, password: `${username}-pass-123` });
  assert.equal(res.status, 200, `login ${username}`);
  session.headers = {
    Cookie: res.cookies.map((c) => c.split(';')[0]).join('; '),
    'X-CSRF-Token': res.body.csrfToken,
  };
  return session;
}

// ---- The household ----

const setup = await call({ ip: nextIp(), headers: {} }, 'POST', '/auth/setup', { username: 'admin', display_name: 'Admin', password: 'admin-pass-123' });
assert.equal(setup.status, 201);

/** @type {Record<string, Session>} */
const sessions = { admin: await login('admin') };
/** @type {Record<string, number>} */
const ids = { admin: db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id };
// member: write. reader: read. blocked: none. child: cared for by caregiver.
for (const [name, familyRole] of [['member', 'parent'], ['reader', 'other'], ['blocked', 'other'], ['child', 'child'], ['caregiver', 'parent']]) {
  const res = await ok(sessions.admin, 'POST', '/auth/users', { username: name, display_name: name, password: `${name}-pass-123`, family_role: familyRole });
  ids[name] = res.user.id;
}
const setRight = db.prepare(`
  INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
  VALUES ('user', ?, ?, ?, ?)
  ON CONFLICT(subject_type, subject_id, resource_type, resource_key) DO UPDATE SET access = excluded.access
`);
setRight.run(String(ids.reader), 'module', 'health', 'read');
setRight.run(String(ids.blocked), 'module', 'health', 'none');
for (const name of Object.keys(ids)) setRight.run(String(ids[name]), 'capability', 'health_use_fasting', 'allow');
db.prepare('INSERT INTO health_care_grants (subject_id, caregiver_id) VALUES (?, ?)').run(ids.child, ids.caregiver);
for (const name of Object.keys(ids)) if (!sessions[name]) sessions[name] = await login(name);

/** @type {number[]} */
const preventionTypes = [];
for (const name of ['Dentist', 'Tetanus']) {
  preventionTypes.push((await ok(sessions.admin, 'POST', '/health/prevention/types', { name, kind: 'checkup', default_interval_months: 6 })).data.id);
}

/**
 * Rows of every area for one person, one private and one shared each, written by
 * the admin's database hand for the accounts that may not write themselves. The
 * text of each row carries `<owner>-private` or `<owner>-shared`.
 */
/** @param {string} owner */
function seed(owner) {
  const id = ids[owner];
  for (const [visibility, mark, day] of [['private', `${owner}-private`, DAY], ['family', `${owner}-shared`, '2026-01-05']]) {
    db.prepare("INSERT INTO health_vitals (user_id, type, value_num, unit, measured_at, note, visibility) VALUES (?, 'weight', 70, 'kg', ?, ?, ?)")
      .run(id, `${day}T07:30`, mark, visibility);
    const med = db.prepare('INSERT INTO medications (user_id, name, active, visibility) VALUES (?, ?, 1, ?)').run(id, mark, visibility).lastInsertRowid;
    db.prepare("INSERT INTO medication_schedules (medication_id, time_of_day, active) VALUES (?, '08:00', 1)").run(med);
    db.prepare("INSERT INTO medication_logs (medication_id, scheduled_at, status, note) VALUES (?, ?, 'taken', ?)").run(med, `${DAY}T08:00`, mark);
    db.prepare('INSERT INTO cycle_periods (user_id, start_date, note, visibility) VALUES (?, ?, ?, ?)').run(id, day, mark, visibility);
    db.prepare("INSERT INTO cycle_day_logs (user_id, log_date, note, intimacy, visibility) VALUES (?, ?, ?, 'protected', ?)").run(id, day, mark, visibility);
    db.prepare("INSERT INTO health_activities (user_id, type, performed_at, note, visibility) VALUES (?, 'running', ?, ?, ?)").run(id, `${day}T07:30`, mark, visibility);
    const report = db.prepare('INSERT INTO health_lab_reports (user_id, report_date, lab_name, visibility) VALUES (?, ?, ?, ?)').run(id, day, mark, visibility).lastInsertRowid;
    db.prepare("INSERT INTO health_lab_results (report_id, analyte, value_num) VALUES (?, ?, 1)").run(report, mark);
    db.prepare("INSERT INTO health_nutrition_entries (user_id, consumed_at, meal_type, title, energy_kcal, visibility, created_by) VALUES (?, ?, 'lunch', ?, 500, ?, ?)")
      .run(id, AT, mark, visibility === 'family' ? 'all' : 'private', id);
    db.prepare("INSERT INTO health_fasts (user_id, start_at, end_at, start_tzid, note, visibility, created_by) VALUES (?, ?, ?, 'UTC', ?, ?, ?)")
      .run(id, `2026-01-0${visibility === 'family' ? 2 : 3}T18:00:00Z`, `2026-01-0${visibility === 'family' ? 3 : 4}T08:00:00Z`, mark, visibility, id);
  }
  for (const [type, visibility] of [[preventionTypes[0], 'private'], [preventionTypes[1], 'family']]) {
    db.prepare('INSERT INTO health_prevention_records (user_id, type_id, given_on, visibility, created_by) VALUES (?, ?, ?, ?, ?)')
      .run(id, type, '2026-01-10', visibility, id);
  }
  db.prepare("INSERT INTO cycle_settings (user_id, remind_period_days_before) VALUES (?, 3)").run(id);
  db.prepare('INSERT INTO health_nutrition_targets (user_id, energy_kcal) VALUES (?, 2000)').run(id);
}
for (const owner of Object.keys(ids)) seed(owner);

/** `server_now` is the clock of the answer, the one field two reads may differ in. */
/** @param {any} data */
function stable(data) {
  if (!data || typeof data !== 'object' || !('server_now' in data)) return data;
  const { server_now: _now, ...rest } = data;
  return rest;
}

const withUser = (/** @type {string} */ path, /** @type {number | undefined} */ userId) => (userId === undefined ? path : `${path}${path.includes('?') ? '&' : '?'}user_id=${userId}`);
const summaryPath = (/** @type {number | undefined} */ userId = undefined) => withUser(`/health/summary?${RANGE}`, userId);

/**
 * Reads every area of `userId` as `viewer` through both ways and compares.
 * @param {string} viewer
 * @param {number | undefined} userId
 * @param {string} label
 * @returns {Promise<any>} the summary, null when refused
 */
async function compare(viewer, userId, label) {
  const session = sessions[viewer];
  const summary = await call(session, 'GET', summaryPath(userId));
  /** @type {Record<string, unknown>} */
  const expected = {};
  for (const [key, path] of Object.entries(AREAS)) {
    // The settings are the caller's own, the route knows no `user_id`: the
    // summary of another person carries none.
    if (key === 'cycle_settings' && userId !== undefined && userId !== ids[viewer]) continue;
    const res = await call(session, 'GET', `/health${withUser(path, userId)}`);
    if (res.status === 200) expected[key] = stable(res.body.data);
  }
  if (summary.status !== 200) {
    assert.deepEqual(expected, {}, `${label}: summary answers ${summary.status}, but areas answer`);
    return null;
  }
  const got = summary.body.data;
  assert.deepEqual(Object.keys(got).sort(), Object.keys(expected).sort(), `${label}: areas`);
  for (const key of Object.keys(expected)) assert.deepEqual(stable(got[key]), expected[key], `${label}: ${key}`);
  return got;
}

const viewers = ['admin', 'member', 'reader', 'blocked', 'child', 'caregiver'];
const subjects = () => [undefined, ...viewers.map((name) => ids[name]), 9999];

/** @param {string} state */
async function matrix(state) {
  for (const viewer of viewers) {
    for (const userId of subjects()) {
      const got = await compare(viewer, userId, `${state}: ${viewer} -> ${userId ?? 'everyone'}`);
      // Independent of the area routes: no private row of another person, unless cared for.
      const text = JSON.stringify(got ?? {});
      for (const owner of viewers) {
        const mayRead = owner === viewer || (viewer === 'caregiver' && owner === 'child');
        if (!mayRead) assert.ok(!text.includes(`${owner}-private`), `${state}: ${viewer} reads a private row of ${owner}`);
      }
    }
  }
}

test('the summary equals the area routes for every viewer and person', async () => {
  await matrix('default');
});

test('the summary of the own account holds every area with its rows', async () => {
  const got = await compare('member', undefined, 'member');
  assert.deepEqual(Object.keys(got).sort(), Object.keys(AREAS).sort());
  const text = JSON.stringify(got);
  assert.ok(text.includes('member-private') && text.includes('admin-shared'));
  assert.ok(!text.includes('admin-private'));
  assert.ok(got.cycle_logs.filter((/** @type {any} */ row) => row.user_id !== ids.member).every((/** @type {any} */ row) => !('intimacy' in row)));
});

// The page always names the person, the own account too (public/pages/health/summary.ts).
// Naming oneself changes no right. The lists narrow to the own rows (#3501); the keys
// that are about one person anyway answer the same with and without it.
test('user_id=me: the own rows only, everything about one person unchanged', async () => {
  for (const viewer of ['admin', 'member', 'caregiver', 'reader', 'child']) {
    const session = sessions[viewer];
    const all = (await call(session, 'GET', summaryPath())).body.data;
    const res = await call(session, 'GET', summaryPath(ids[viewer]));
    assert.equal(res.status, 200, viewer);
    const own = res.body.data;
    assert.deepEqual(Object.keys(own).sort(), Object.keys(all).sort(), `${viewer}: areas`);
    for (const key of ['cycle_settings', 'fasting', 'prevention_due', 'nutrition']) {
      assert.deepEqual(stable(own[key]), stable(all[key]), `${viewer}: ${key}`);
    }
    for (const key of ['vitals', 'medications', 'cycle_periods', 'cycle_logs', 'labs', 'activities']) {
      assert.deepEqual(own[key], all[key].filter((/** @type {any} */ row) => row.user_id === ids[viewer]), `${viewer}: ${key}`);
      assert.ok(own[key].length, `${viewer}: ${key} has own rows`);
    }
  }
});

// `from`, `to` and `type` filter an area route. The summary hands its readers only
// the person, so such a parameter may not narrow one key behind the page's back.
test('the filters of the area routes do not reach the summary', async () => {
  const plain = (await call(sessions.member, 'GET', summaryPath())).body.data;
  const res = await call(sessions.member, 'GET', `${summaryPath()}&from=2999-01-01&to=2999-01-02&type=none`);
  assert.equal(res.status, 200);
  for (const key of ['vitals', 'cycle_periods', 'cycle_logs', 'labs', 'activities']) {
    assert.ok(plain[key].length, `${key} has rows`);
    assert.deepEqual(res.body.data[key], plain[key], key);
  }
});

// #3759: the page asks for a period and the newest per type, never the whole history. The
// summary takes the same window, and neither its rows nor its counts tell more than /vitals.
test('the vitals window of the summary equals GET /vitals for every viewer and person', async () => {
  const insert = db.prepare("INSERT INTO health_vitals (user_id, type, value_num, unit, measured_at, visibility) VALUES (?, 'pulse', ?, 'bpm', ?, ?)");
  for (const owner of viewers) for (let day = 1; day <= 6; day += 1) insert.run(ids[owner], 60 + day, `2025-03-0${day}T08:00`, day % 2 ? 'private' : 'family');
  for (const viewer of viewers) {
    for (const userId of subjects()) {
      const label = `${viewer} -> ${userId ?? 'everyone'}`;
      const route = await call(sessions[viewer], 'GET', withUser('/health/vitals?latest=1&from=2025-03-02&to=2025-03-03~', userId));
      const summary = await call(sessions[viewer], 'GET', `${summaryPath(userId)}&vitals_latest=1&vitals_from=2025-03-02&vitals_to=2025-03-03~`);
      assert.equal(summary.status, route.status, label);
      if (route.status !== 200) continue;
      assert.deepEqual(summary.body.data.vitals, route.body.data, `${label}: rows`);
      assert.deepEqual(summary.body.data.vital_unit_counts, route.body.unit_counts, `${label}: counts`);
    }
  }
  const own = (await call(sessions.member, 'GET', `${summaryPath(ids.member)}&vitals_latest=1&vitals_from=2025-03-02&vitals_to=2025-03-03~`)).body.data;
  assert.deepEqual(own.vitals.filter((/** @type {any} */ row) => row.type === 'pulse').map((/** @type {any} */ row) => row.value_num), [66, 63, 62], 'newest one and the two days');
  assert.equal(own.vital_unit_counts.find((/** @type {any} */ c) => c.type === 'pulse').count, 6, 'counts over the whole history');
  const foreign = (await call(sessions.member, 'GET', `${summaryPath(ids.child)}&vitals_latest=1`)).body.data;
  assert.equal(foreign.vital_unit_counts.find((/** @type {any} */ c) => c.type === 'pulse').count, 3, 'private readings are not counted for others');
  assert.ok(!('vital_unit_counts' in (await call(sessions.member, 'GET', summaryPath())).body.data), 'as on /vitals: no counts without a window');
  for (const bad of ['vitals_latest=0', 'vitals_latest=101', 'vitals_latest=x']) {
    assert.equal((await call(sessions.member, 'GET', `${summaryPath()}&${bad}`)).status, 400, bad);
  }
  db.prepare("DELETE FROM health_vitals WHERE type = 'pulse'").run();
});

test('a caregiver reads the private rows of the cared-for person, others do not', async () => {
  const cared = await compare('caregiver', ids.child, 'caregiver -> child');
  assert.ok(JSON.stringify(cared.vitals).includes('child-private'));
  assert.ok(JSON.stringify(cared.medications).includes('child-private'));
  const other = await compare('member', ids.child, 'member -> child');
  assert.ok(!JSON.stringify(other).includes('child-private'));
});

test('a blocked module answers 403, a read-only one reads', async () => {
  const blocked = await call(sessions.blocked, 'GET', summaryPath());
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.data, undefined);
  assert.equal((await call(sessions.reader, 'GET', summaryPath())).status, 200);
});

test('an API token needs the health scope', async () => {
  for (const [scope, status] of /** @type {Array<[string, number]>} */ ([['health:read', 200], ['tasks:read', 403]])) {
    const created = await ok(sessions.admin, 'POST', '/auth/api-tokens', { name: scope, scopes: [scope], subject_user_id: ids.member });
    const session = { ip: nextIp(), headers: { Authorization: `Bearer ${created.token}` } };
    const res = await call(session, 'GET', summaryPath());
    assert.equal(res.status, status, scope);
    if (status === 200) assert.ok(!JSON.stringify(res.body).includes('admin-private'));
  }
});

test('without the fasting capability the summary has no fasting, like the route', async () => {
  setRight.run(String(ids.member), 'capability', 'health_use_fasting', 'none');
  const own = await compare('member', undefined, 'member without fasting');
  assert.ok(!('fasting' in own));
  // Another person who may not fast: the route refuses them as a subject.
  const about = await compare('admin', ids.member, 'admin -> member without fasting');
  assert.ok(!('fasting' in about));
  await matrix('fasting off');
  setRight.run(String(ids.member), 'capability', 'health_use_fasting', 'allow');
});

test('with the cycle area switched off the summary still follows the cycle routes', async () => {
  await ok(sessions.member, 'PUT', '/preferences', { health_cycle_enabled_user: false });
  const prefs = await ok(sessions.member, 'GET', '/preferences');
  assert.equal(prefs.data.health_cycle_effective, false);
  await compare('member', undefined, 'member without cycle');
  await compare('admin', ids.member, 'admin -> member without cycle');
});
