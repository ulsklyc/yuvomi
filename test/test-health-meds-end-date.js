/**
 * Module: Health test - the end date of a medication (#1942)
 * Purpose: `medications.end_date` is the last day of intake. One fixture, three
 *          readers, the real code of each: the reminder run
 *          (`processDueMedications()`), the health page (`computeDueDoses()`
 *          behind the renderers, fed with what the page loads) and the start
 *          page route (`GET /dashboard`). The last day is in, the next day is
 *          out, on the household's day - which differs from the UTC day at the
 *          instants used here.
 * Run: npm run test:health-meds
 */
import test, { mock } from 'node:test';
import { markupOf } from './lit-markup.js';
import assert from 'node:assert/strict';
import http from 'node:http';
// @ts-expect-error the driver ships no type declarations (TS7016)
import Database from 'better-sqlite3-multiple-ciphers';
import { createHealthApp } from './health-app.js';

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = 'health-meds-end-date-test-secret';

const { resolvePermissions, buildSessionModuleAccess } = await import('../server/authorize/index.ts');
const { MIGRATIONS, get, _setTestDatabase } = await import('../server/db.js');
const { default: dashboardRouter } = await import('../server/routes/dashboard.js');
const { processDueMedications } = await import('../server/services/medication-scheduler.js');
const { __test: page } = await import('../public/pages/health/index.ts');
const { medicationEndedOn } = await import('../public/shared/medication-end.ts');
const { utcDateKey } = await import('../server/utils/timezone.js');
const tzClient = await import('../public/shared/timezone.ts');
const { withHealth, settle } = await import('./health-harness.js');

const ZONE = 'Europe/Berlin';
// The household's last day of intake in most cases below.
const LAST_DAY = '2026-10-05';
// 00:30 in Berlin on the last day; in UTC it is still the day before.
const LAST_DAY_EARLY = '2026-10-04T22:30:00Z';
// 00:30 in Berlin on the day after; in UTC it is still the last day.
const NEXT_DAY_EARLY = '2026-10-05T22:30:00Z';

function buildMigratedDatabase() {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  database.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, description TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))`);
  for (const m of MIGRATIONS) {
    if (typeof m.up === 'function') m.up(database); else database.exec(m.up);
    if (typeof m.afterUp === 'function') m.afterUp(database);
    database.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)').run(m.version, m.description);
  }
  database.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('household_timezone', ?)").run(ZONE);
  return database;
}

const moduleDatabase = get();
const db = buildMigratedDatabase();
_setTestDatabase(db);
moduleDatabase.close();

const ANNA = Number(db.prepare(`INSERT INTO users (username, display_name, password_hash, role)
  VALUES ('anna-1942', 'Anna', '$2b$12$x', 'admin')`).run().lastInsertRowid);

const app = await createHealthApp({
  auth: (req, _res, next) => {
    const user = db.prepare('SELECT id, role, family_role FROM users WHERE id = ?').get(ANNA);
    req.authUserId = user.id;
    req.authRole = user.role;
    req.session = { userId: user.id, role: user.role };
    req.sessionModuleAccess = buildSessionModuleAccess(resolvePermissions(db, user));
    next();
  },
  after: [['/api/v1/dashboard', dashboardRouter]],
});
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
const address = server.address();
assert.ok(address && typeof address === 'object');
const base = `http://127.0.0.1:${address.port}/api/v1`;

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
});

/** @param {string} method @param {string} path @param {object} [body] */
async function request(method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** @param {string} method @param {string} path @param {object} [body] */
async function call(method, path, body) {
  const res = await request(method, path, body);
  assert.ok(res.status < 300, `${method} ${path} -> ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

/** A medication with a daily plan, created the way the dialog does it. */
async function addMedication(
  /** @type {string} */ name,
  /** @type {Record<string, any>} */ { time = '00:15', schedule = {}, ...fields } = {},
) {
  const med = (await call('POST', '/health/medications', {
    name, ...fields, schedules: [{ time_of_day: time, ...schedule }],
  })).data;
  return { id: med.id, scheduleId: med.schedules[0].id };
}

/** @param {{ id: number, scheduleId: number }} med @param {string} day */
async function logTaken(med, day, time = '00:15') {
  await call('POST', `/health/medications/${med.id}/logs`, {
    schedule_id: med.scheduleId, scheduled_at: `${day}T${time}`, status: 'taken', taken_at: `${day}T${time}`,
  });
}

/** Runs `fn` with the clock fixed, the page in the household zone, on an empty table. */
/** @param {string} instant @param {() => Promise<void>} fn */
async function at(instant, fn) {
  mock.timers.enable({ apis: ['Date'], now: new Date(instant) });
  tzClient.setDisplayTimeZone(ZONE);
  try {
    return await fn();
  } finally {
    page.setViewStateForTest('meds', { list: [], schedulesByMed: {}, logsByMed: {}, personId: null, meId: null });
    page.setViewStateForTest('overview', { meds: [], schedulesByMed: {}, logsByMed: {}, personId: null, meId: null });
    tzClient.setDisplayTimeZone(null);
    mock.timers.reset();
  }
}

const reset = () => db.prepare('DELETE FROM medications').run();

/** Loads the page state with the same request the page sends. */
async function loadPage() {
  /** @type {Array<Record<string, any>>} */
  const list = (await call('GET', `/health/medications?user_id=${ANNA}&include=schedules,logs&logs_from=2026-09-01T00:00&logs_to=2026-12-31T23:59`)).data;
  const schedulesByMed = Object.fromEntries(list.map((m) => [m.id, m.schedules]));
  const logsByMed = Object.fromEntries(list.map((m) => [m.id, m.logs]));
  page.setViewStateForTest('meds', { list, schedulesByMed, logsByMed, personId: ANNA, meId: ANNA });
  page.setViewStateForTest('overview', { meds: list, schedulesByMed, logsByMed, personId: ANNA, meId: ANNA });
  return list;
}

const namesIn = (/** @type {string} */ html) => [...html.matchAll(/health-dose__name">([^<·]*)/g)].map(([, name]) => name.trim()).sort();

/** Medications the reminder run creates a dose for at `now`. */
async function scheduledNames(now = new Date()) {
  db.prepare('DELETE FROM medication_logs WHERE status = ?').run('pending');
  await processDueMedications(db, {
    now,
    pushService: { async sendPushToUser() { return 0; } },
    channelStore: { listEnabledChannelsForUser: () => [] },
    providers: {},
  });
  return db.prepare(`SELECT m.name FROM medication_logs l JOIN medications m ON m.id = l.medication_id
    WHERE l.status = 'pending' ORDER BY m.name`).all().map((/** @type {Record<string, any>} */ r) => r.name);
}

/** What each of the three readers says is due today. */
async function readers() {
  await loadPage();
  const medsTab = namesIn(markupOf(page.dueTodayMarkup()));
  const overview = namesIn(markupOf(page.overviewDueMarkup()));
  const upcoming = namesIn(markupOf(page.overviewUpcomingMarkup()));
  const tile = (await call('GET', '/dashboard')).health;
  const reminders = await scheduledNames();
  return { medsTab, overview, upcoming, tile, reminders };
}

test('#1942: the predicate - the last day is in, the day after is out, no date never ends', () => {
  assert.equal(medicationEndedOn({ end_date: LAST_DAY }, '2026-10-04'), false);
  assert.equal(medicationEndedOn({ end_date: LAST_DAY }, LAST_DAY), false);
  assert.equal(medicationEndedOn({ end_date: LAST_DAY }, '2026-10-06'), true);
  assert.equal(medicationEndedOn({ end_date: null }, '2099-01-01'), false);
  assert.equal(medicationEndedOn({}, '2099-01-01'), false);
  assert.equal(medicationEndedOn(null, '2099-01-01'), false);
});

test('#1942: on the last day all three readers have the dose', () => { reset(); return at(LAST_DAY_EARLY, async () => {
  await addMedication('Antibiotic', { end_date: LAST_DAY });
  await addMedication('Forever');
  const seen = await readers();
  assert.deepEqual(seen.medsTab, ['Antibiotic', 'Forever']);
  assert.deepEqual(seen.overview, ['Antibiotic', 'Forever']);
  assert.equal(seen.tile.dosesTotal, 2);
  assert.deepEqual(seen.reminders, ['Antibiotic', 'Forever']);
}); });

test('#1942: the day after, none of the three has it - on the household day, not the UTC day', () => { reset(); return at(NEXT_DAY_EARLY, async () => {
  assert.equal(utcDateKey(new Date()), LAST_DAY, 'reach: in UTC it is still the last day');
  await addMedication('Antibiotic', { end_date: LAST_DAY, time: '00:15' });
  await addMedication('Forever');
  const seen = await readers();
  assert.deepEqual(seen.medsTab, ['Forever']);
  assert.deepEqual(seen.overview, ['Forever']);
  assert.equal(seen.tile.dosesTotal, 1);
  assert.equal(seen.tile.nextDose.name, 'Forever');
  assert.deepEqual(seen.reminders, ['Forever']);
}); });

test('#1942: an evening dose of the last day is still reminded at 23:59 household time', () => { reset(); return at('2026-10-05T21:59:00Z', async () => {
  await addMedication('Antibiotic', { end_date: LAST_DAY, time: '23:59' });
  const seen = await readers();
  assert.deepEqual(seen.upcoming, ['Antibiotic']);
  assert.equal(seen.tile.dosesTotal, 1);
  assert.deepEqual(seen.reminders, ['Antibiotic']);
}); });

test('#1942: moving the date later or clearing it restores from today, nothing is caught up', () => { reset(); return at('2026-10-08T10:00:00Z', async () => {
  const med = await addMedication('Antibiotic', { end_date: LAST_DAY });
  assert.deepEqual((await readers()).reminders, []);
  for (const end_date of ['2026-10-08', '2026-10-20', null, '']) {
    await call('PATCH', `/health/medications/${med.id}`, { end_date: '2026-10-01' });
    await call('PATCH', `/health/medications/${med.id}`, { end_date });
    const seen = await readers();
    const label = JSON.stringify(end_date);
    assert.deepEqual(seen.medsTab, ['Antibiotic'], label);
    assert.equal(seen.tile.dosesTotal, 1, label);
    assert.deepEqual(seen.reminders, ['Antibiotic'], label);
    assert.deepEqual(db.prepare('SELECT scheduled_at FROM medication_logs').all().map((/** @type {Record<string, any>} */ r) => r.scheduled_at),
      ['2026-10-08T00:15'], 'only today is created');
  }
}); });

test('#1942: a plan window still works beside the date, the earlier of the two ends wins', () => { reset(); return at('2026-10-05T10:00:00Z', async () => {
  await addMedication('PlanEndedFirst', { end_date: '2026-10-20', schedule: { end_date: '2026-10-04' } });
  await addMedication('PlanEndsLater', { end_date: '2026-10-04', schedule: { end_date: '2026-10-20' } });
  await addMedication('PlanNotStarted', { end_date: '2026-10-20', schedule: { start_date: '2026-10-06' } });
  await addMedication('PlanLastDay', { end_date: '2026-10-20', schedule: { end_date: LAST_DAY } });
  await addMedication('PlanStartsToday', { schedule: { start_date: LAST_DAY } });
  const seen = await readers();
  const expected = ['PlanLastDay', 'PlanStartsToday'];
  assert.deepEqual(seen.medsTab, expected);
  assert.equal(seen.tile.dosesTotal, 2);
  assert.deepEqual(seen.reminders, expected);
}); });

test('#1942: a future end date does not bring an inactive medication back', () => { reset(); return at('2026-10-05T10:00:00Z', async () => {
  await addMedication('Off', { end_date: '2026-10-20', active: false });
  const seen = await readers();
  assert.deepEqual(seen.medsTab, []);
  assert.equal(seen.tile.dosesTotal, 0);
  assert.deepEqual(seen.reminders, []);
}); });

test('#1942: an ended medication no longer counts for the refill note', () => { reset(); return at('2026-10-06T10:00:00Z', async () => {
  await addMedication('Antibiotic', { end_date: LAST_DAY, stock_qty: 1, refill_threshold: 5 });
  let tile = (await call('GET', '/dashboard')).health;
  assert.equal(tile.lowStockCount, 0);
  assert.equal(tile.hasMeds, false, 'like a tile whose only medication is inactive');
  await addMedication('Forever', { stock_qty: 1, refill_threshold: 5 });
  tile = (await call('GET', '/dashboard')).health;
  assert.equal(tile.lowStockCount, 1);
  await loadPage();
  const cards = markupOf(page.medListMarkup());
  assert.equal((cards.match(/health\.meds\.stock\.low/g) || []).length, 1, 'and its card does not ask for a refill');
}); });

for (const [clock, now] of [['at noon', '2026-10-06T10:00:00Z'], ['after midnight, the UTC day still the last one', NEXT_DAY_EARLY]]) test(`#1942: ${clock} the card says ended, sorts with the inactive ones, and leaves the as-needed list`, () => { reset(); return at(now, async () => {
  await addMedication('Aaa-ended', { end_date: LAST_DAY });
  await addMedication('Bbb-off', { active: false });
  await addMedication('Ccc-lastday', { end_date: '2026-10-06' });
  await addMedication('Ddd-current');
  await call('POST', '/health/medications', { name: 'Eee-prn-ended', prn: true, end_date: LAST_DAY });
  const list = await loadPage();
  assert.deepEqual(list.map((/** @type {Record<string, any>} */ m) => m.name), ['Ccc-lastday', 'Ddd-current', 'Aaa-ended', 'Bbb-off', 'Eee-prn-ended']);
  const cards = markupOf(page.medListMarkup());
  assert.equal((cards.match(/health\.meds\.badge\.ended/g) || []).length, 2);
  assert.equal((cards.match(/health\.meds\.badge\.inactive/g) || []).length, 1);
  assert.equal((cards.match(/is-inactive/g) || []).length, 3);
  assert.deepEqual(page.prnMeds('meds').map((/** @type {Record<string, any>} */ m) => m.name), []);
  assert.deepEqual(page.prnMeds('overview').map((/** @type {Record<string, any>} */ m) => m.name), []);
}); });

test('#1942: adherence and streak count the days up to the last day of intake and none after', () => { reset(); return at('2026-10-07T10:00:00Z', async () => {
  // Window 10-01 .. 10-07. Antibiotic: last day 10-05, taken on all five days.
  const antibiotic = await addMedication('Antibiotic', { end_date: LAST_DAY });
  for (const day of ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05']) await logTaken(antibiotic, day);
  // An intake booked after the end must not cover a missed dose of another medication.
  await logTaken(antibiotic, '2026-10-06');
  const forever = await addMedication('Forever');
  for (const day of ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05', '2026-10-07']) await logTaken(forever, day);
  await loadPage();
  // Planned: 5 + 7 = 12, taken inside the course: 5 + 6 = 11.
  const pct = (/** @type {string} */ html, /** @type {string} */ cls) => html.match(new RegExp(`${cls}">(\\d+)%`))?.[1];
  assert.equal(pct(markupOf(page.adherenceMarkup()), 'metric-card__value'), '92');
  const overview = markupOf(page.overviewAdherenceMarkup());
  assert.equal(pct(overview, 'health-overview__stat-value'), '92');
  // Today counts (1 of 1), 10-06 was missed by Forever.
  assert.match(overview, /health-overview__streak-icon[^>]*><\/i>\s*1\s*</);
}); });

test('#1942: the date is validated, a past one is allowed, leaving it out changes nothing', () => { reset(); return at('2026-10-05T10:00:00Z', async () => {
  const past = (await call('POST', '/health/medications', { name: 'Done', end_date: '2020-01-01' })).data;
  assert.equal(past.end_date, '2020-01-01');
  assert.equal((await call('PATCH', `/health/medications/${past.id}`, { note: 'x' })).data.end_date, '2020-01-01');
  assert.equal((await call('POST', '/health/medications', { name: 'Open' })).data.end_date, null);
  for (const end_date of ['2026-02-30', '05.10.2026', 'soon']) {
    assert.equal((await request('PATCH', `/health/medications/${past.id}`, { end_date })).status, 400, end_date);
    assert.equal((await request('POST', '/health/medications', { name: 'Bad', end_date })).status, 400, end_date);
  }
}); });

test('#1942: the sort order goes by the household day where the UTC day is still the last one', () => { reset(); return at(NEXT_DAY_EARLY, async () => {
  assert.equal(utcDateKey(new Date()), LAST_DAY, 'reach: in UTC it is still the last day');
  await addMedication('Aaa-ended', { end_date: LAST_DAY });
  await addMedication('Bbb-current');
  const names = (await call('GET', '/health/medications')).data.map((/** @type {Record<string, any>} */ m) => m.name);
  assert.deepEqual(names, ['Bbb-current', 'Aaa-ended']);
}); });

test('#1942: the "Medications" status line names current medications only, by the household day', () => at(NEXT_DAY_EARLY, async () => {
  const list = [
    { id: 1, user_id: 1, name: 'Antibiotic', active: 1, end_date: LAST_DAY },
    { id: 2, user_id: 1, name: 'LastDayToday', active: 1, end_date: '2026-10-06' },
    { id: 3, user_id: 1, name: 'Forever', active: 1, end_date: null },
    { id: 4, user_id: 1, name: 'Off', active: 0, end_date: null },
  ];
  await withHealth({ route: '/health', answers: { '/health/medications': { data: list } } }, async ({ container }) => {
    tzClient.setDisplayTimeZone(ZONE);
    const { refreshAreaStatus } = await import('../public/pages/health/area-status.ts');
    await refreshAreaStatus('meds');
    await settle(10);
    assert.equal(container.querySelector('[data-health-area-status="meds"]')?.textContent, 'LastDayToday, Forever');
  });
}));

// ---------------------------------------------------------------------------
// The dialog: the only way to the field in the app
// ---------------------------------------------------------------------------

/**
 * Opens the real dialog, draws it with its own `mount` and submits it. `edit`
 * changes the drawn fields before. The date picker's text field is the one part
 * put in by hand: the component itself does not run here.
 * @param {Record<string, any> | null} med
 * @param {(panel: any) => void} edit
 */
async function submitDialog(med, edit) {
  /** @type {Array<[string, string, Record<string, any>]>} */
  const sent = [];
  const answer = (/** @type {string} */ verb) => async (/** @type {string} */ path, /** @type {any} */ body) => { sent.push([verb, path, body]); return { data: { id: 7 } }; };
  /** @type {string[]} */
  const errors = [];
  const g = /** @type {any} */ (globalThis);
  await withHealth({ route: '/health/meds', writes: { post: answer('POST'), patch: answer('PATCH') } }, async ({ doc, opened }) => {
    opened.length = 0;
    page.openMedModal(/** @type {any} */ (med));
    const opts = /** @type {any} */ (opened[0]);
    assert.ok(opts, 'reach: the dialog opened');
    const panel = doc.createElement('div');
    doc.body.append(panel);
    opts.mount(panel, { signal: new AbortController().signal });
    opts.onSave(panel);
    edit(panel);
    g.__reportFieldError = (/** @type {any} */ field, /** @type {string} */ text) => { errors.push(`${field.id}: ${text}`); };
    try {
      panel.querySelector('#med-form')?.dispatchEvent({ type: 'submit', preventDefault() {} });
      await settle(20);
    } finally {
      delete g.__reportFieldError;
    }
  });
  return { sent, errors };
}

const STORED = { id: 7, user_id: 1, name: 'Antibiotic', active: 1, prn: 0, visibility: 'private', end_date: LAST_DAY };

test('#1942: the dialog opens with the stored date, changing only the name sends it unchanged', async () => {
  const { sent, errors } = await submitDialog(STORED, (panel) => { panel.querySelector('#med-name').value = 'Amoxicillin'; });
  assert.deepEqual(errors, []);
  assert.equal(sent.length, 1);
  const [verb, path, body] = sent[0];
  assert.deepEqual([verb, path, body.name, body.end_date], ['PATCH', '/health/medications/7', 'Amoxicillin', LAST_DAY]);
});

test('#1942: the dialog sends a new date, when adding and when editing', async () => {
  const setDate = (/** @type {any} */ panel) => {
    panel.querySelector('#med-name').value = 'Amoxicillin';
    panel.querySelector('#med-end-date').value = '2026-11-01';
  };
  for (const [med, verb] of /** @type {Array<[any, string]>} */ ([[STORED, 'PATCH'], [null, 'POST']])) {
    const { sent } = await submitDialog(med, setDate);
    assert.deepEqual(sent.map(([v, , body]) => [v, body.end_date]), [[verb, '2026-11-01']]);
  }
});

test('#1942: an unreadable date reports at the field and sends no request', async () => {
  const { sent, errors } = await submitDialog(STORED, (panel) => {
    const field = panel.querySelector('#med-end-date');
    // What the picker does with a text it cannot read: the text stays, the value is empty.
    field.insertAdjacentHTML('beforeend', '<input type="text">');
    field.querySelector('input').value = '31.02.2026';
    field.value = '';
  });
  assert.deepEqual(sent, []);
  assert.deepEqual(errors, ['med-end-date: health.meds.endDateInvalid']);
});

test('#1942: an emptied field sends null and so clears the date', async () => {
  const { sent, errors } = await submitDialog(STORED, (panel) => {
    const field = panel.querySelector('#med-end-date');
    field.insertAdjacentHTML('beforeend', '<input type="text">');
    field.value = '';
  });
  assert.deepEqual(errors, []);
  assert.equal(sent.length, 1);
  assert.strictEqual(sent[0][2].end_date, null);
});
