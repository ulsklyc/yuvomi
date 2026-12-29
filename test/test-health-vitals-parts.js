/**
 * Test: the health readings loaded in parts
 * Purpose: the health views ask GET /vitals for the newest readings per type
 *          plus the period they show, instead of the whole history. Held here
 *          against the real route: what a view computes from the parts is what
 *          it computed from the full list (series of every range, latest, delta,
 *          unit, recent list, types present, status line, after a delete too),
 *          and neither a row nor a count shows more than the full list does.
 *          Histories are random but seeded: mixed units, equal times, gaps,
 *          future dates and old date shapes.
 * Run: npm run test:health-vitals
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHealthApp } from './health-app.js';

const dbmod = await import('../server/db.js');
const db = dbmod.get();
const { computeVitalSeries, VITAL_TYPES } = await import('../public/utils/health-vitals.ts');
const {
  countVital, mergeVitalRows, spanCovered, VITAL_LATEST, vitalSpan, vitalsPath,
} = await import('../public/utils/health-vitals-window.ts');
const { addLocalDays } = await import('../public/shared/date.ts');

/** @param {string} name @param {string} familyRole */
function user(name, familyRole) {
  return Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role, family_role) VALUES (?, ?, 'x', 'member', ?)")
    .run(name, name, familyRole).lastInsertRowid);
}
const PARENT = user('parts-parent', 'parent');
const OTHER = user('parts-other', 'parent');
const CHILD = user('parts-child', 'child');
db.prepare('INSERT INTO health_care_grants (caregiver_id, subject_id) VALUES (?, ?)').run(PARENT, CHILD);

let actor = PARENT;
const app = await createHealthApp({ auth: (req, _res, next) => { req.authUserId = actor; req.session = {}; next(); } });
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}/api/v1`;
test.after(() => server.close());

/** @param {number} viewer @param {string} path */
async function get(viewer, path) {
  actor = viewer;
  const res = await fetch(base + path);
  assert.equal(res.status, 200, path);
  return res.json();
}

/** Seeded, so a failure can be run again. @param {number} seed */
function random(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TODAY = '2026-12-07';
/** @type {Record<string, (string|null)[]>} */
const UNITS = {
  weight: ['kg', 'lb', 'g', 'KG ', null, 'stone'], glucose: ['mg/dL', 'mmol/L', null], temp: ['°C', '°F'],
  height: ['cm', 'in'], head_circumference: ['cm', 'in', null], bp: ['mmHg'], spo2: ['%'], sleep: ['h'], mood: [null],
};

/** A history of one to three people. @param {() => number} rnd */
function seed(rnd) {
  db.prepare('DELETE FROM health_vitals').run();
  const pick = (/** @type {any} */ list) => list[Math.floor(rnd() * list.length)];
  const insert = db.prepare(`INSERT INTO health_vitals (user_id, type, value_num, value_num2, value_num3, unit, measured_at, visibility)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const types = VITAL_TYPES.filter(() => rnd() < 0.5);
  const spread = pick([3, 40, 400, 1500]);
  const count = pick([0, 1, 2, 5, 30, 150, 400]);
  const mainUnit = rnd();
  const times = [];
  for (let i = 0; i < count && types.length; i++) {
    const type = pick(types);
    const day = addLocalDays(TODAY, Math.floor(rnd() * rnd() * -spread) + (rnd() < 0.05 ? Math.floor(rnd() * 45) : 0));
    const hm = `${String(Math.floor(rnd() * 24)).padStart(2, '0')}:${pick(['00', '15', '30'])}`;
    let at = pick([`${day}T${hm}`, `${day}T${hm}`, `${day}T${hm}`, `${day}T${hm}`, day, `${day} ${hm}`, `${day}T${hm}:00`, `${day}T${hm}:00.000Z`]);
    if (times.length && rnd() < 0.15) at = pick(times);
    times.push(at);
    const units = UNITS[type];
    const unit = rnd() < mainUnit ? units[Math.floor(mainUnit * 7) % units.length] : pick(units);
    insert.run(pick([PARENT, PARENT, PARENT, OTHER, CHILD]), type, rnd() < 0.03 ? null : Math.round(rnd() * 1000) / 10,
      type === 'bp' ? 80 : null, type === 'bp' && rnd() < 0.8 ? 70 : null, unit, at, rnd() < 0.5 ? 'family' : 'private');
  }
}

const series = (/** @type {any} */ rows, /** @type {any} */ unitCounts, /** @type {any} */ type, /** @type {any} */ range, /** @type {any} */ anchor) => computeVitalSeries(rows, { type, range, anchor, today: TODAY, unitCounts });
/** What vital-sheet.ts lists and area-status.ts names. */
const recent = (/** @type {any} */ rows, /** @type {any} */ type) => rows.filter((/** @type {any} */ r) => r.type === type)
  .sort((/** @type {any} */ a, /** @type {any} */ b) => String(b.measured_at).localeCompare(String(a.measured_at))).slice(0, 8);
const newest = (/** @type {any} */ rows) => rows.reduce((/** @type {any} */ best, /** @type {any} */ row) => (!best || String(row.measured_at) > String(best.measured_at) ? row : best), null);

/** The view as the page holds it: the first read, then one read per period not held. */
/** @param {number} viewer @param {number|null} person */
async function partsView(viewer, person) {
  const span = vitalSpan('month', TODAY, { today: TODAY });
  const first = await get(viewer, vitalsPath(person, { span, latest: VITAL_LATEST }));
  const view = /** @type {any} */ ({ rows: first.data, units: first.unit_counts, spans: [span], reads: 1 });
  view.show = async (/** @type {any} */ range, /** @type {any} */ anchor) => {
    const want = vitalSpan(range, anchor, { today: TODAY });
    if (spanCovered(view.spans, want)) return;
    view.reads++;
    view.rows = mergeVitalRows(view.rows, (await get(viewer, vitalsPath(person, { span: want }))).data);
    view.spans.push(want);
  };
  return view;
}

test('the parts give every view what the full list gave', async () => {
  let cases = 0;
  for (let n = 0; n < 80; n++) {
    const rnd = random(n + 1);
    seed(rnd);
    /** @type {[number, number | null][]} */
    const views = [[PARENT, PARENT], [OTHER, PARENT], [PARENT, CHILD], [CHILD, null]];
    for (const [viewer, person] of views) {
      const full = (await get(viewer, vitalsPath(person, {}))).data;
      const view = await partsView(viewer, person);
      const at = `history ${n + 1}, viewer ${viewer}, person ${person}`;

      for (const type of VITAL_TYPES) {
        assert.deepEqual(recent(view.rows, type), recent(full, type), `${at}: recent ${type}`);
      }
      assert.deepEqual(new Set(view.rows.map((/** @type {any} */ r) => r.type)), new Set(full.map((/** @type {any} */ r) => r.type)), `${at}: types`);
      const one = await get(viewer, `${vitalsPath(person, {})}${person ? '&' : '?'}latest=1`);
      assert.deepEqual(newest(one.data), newest(full), `${at}: status line`);

      // The overview: the month of the tiles plus the latest two of each type.
      const month = await get(viewer, vitalsPath(person, { span: vitalSpan('month', TODAY, { today: TODAY }), latest: 2 }));
      for (const type of VITAL_TYPES) {
        assert.deepEqual(series(month.data, month.unit_counts, type, 'month', TODAY), series(full, null, type, 'month', TODAY), `${at}: overview ${type}`);
        cases++;
      }

      let anchor = TODAY;
      for (let step = 0; step < 14; step++) {
        const range = ['day', 'week', 'month', 'year'][Math.floor(rnd() * 4)];
        const dated = full.length ? String(full[Math.floor(rnd() * full.length)].measured_at).slice(0, 10) : TODAY;
        anchor = rnd() < 0.5 ? dated : addLocalDays(anchor, Math.floor(rnd() * 80) - 60);
        await view.show(range, anchor);
        // The chart's range, and the range of the cards on a day.
        for (const shown of range === 'day' ? ['day', 'week'] : [range]) {
          for (const type of VITAL_TYPES) {
            assert.deepEqual(series(view.rows, view.units, type, shown, anchor), series(full, null, type, shown, anchor), `${at}: ${type} ${shown} ${anchor}`);
            cases++;
          }
        }
      }

      // Deletes before anything is read again: the next latest moves up, unit counts follow.
      let left = full;
      for (let d = 0; d < 6 && left.length; d++) {
        const type = left[0].type;
        const gone = recent(left, type)[Math.floor(rnd() * Math.min(3, recent(left, type).length))];
        left = left.filter((/** @type {any} */ r) => r.id !== gone.id);
        view.units = countVital(view.units, gone, -1);
        view.rows = view.rows.filter((/** @type {any} */ r) => r.id !== gone.id);
        assert.deepEqual(recent(view.rows, type), recent(left, type), `${at}: recent after delete`);
        assert.deepEqual(series(view.rows, view.units, type, 'month', TODAY), series(left, null, type, 'month', TODAY), `${at}: series after delete`);
        cases++;
      }
    }
  }
  assert.ok(cases > 10000, `cases: ${cases}`);
});

test('latest: neither a row nor a count tells more than the full list', async () => {
  db.prepare('DELETE FROM health_vitals').run();
  const insert = db.prepare('INSERT INTO health_vitals (user_id, type, value_num, unit, measured_at, visibility) VALUES (?, ?, ?, ?, ?, ?)');
  insert.run(PARENT, 'weight', 80, 'kg', '2026-12-01T07:00', 'private');
  insert.run(PARENT, 'weight', 176, 'lb', '2020-12-01T07:00', 'family');
  insert.run(PARENT, 'temp', 37, '°C', '2026-12-02T07:00', 'private');
  insert.run(CHILD, 'height', 120, 'cm', '2026-12-01T07:00', 'private');

  const other = await get(OTHER, `/health/vitals?user_id=${PARENT}&latest=16`);
  assert.deepEqual(other.data.map((/** @type {any} */ r) => r.unit), ['lb']);
  assert.deepEqual(other.unit_counts, [{ type: 'weight', unit: 'lb', count: 1 }]);
  const child = await get(CHILD, `/health/vitals?user_id=${PARENT}&latest=1&from=2000-01-01`);
  assert.deepEqual(child.unit_counts, [{ type: 'weight', unit: 'lb', count: 1 }]);
  // A caregiver reads the private rows of the child, in the counts too.
  const care = await get(PARENT, `/health/vitals?user_id=${CHILD}&latest=16`);
  assert.deepEqual(care.unit_counts, [{ type: 'height', unit: 'cm', count: 1 }]);
  assert.deepEqual((await get(OTHER, `/health/vitals?user_id=${CHILD}&latest=16`)), { data: [], unit_counts: [] });
});

test('latest: from and to add their period, type narrows, without it the answer is the list', async () => {
  db.prepare('DELETE FROM health_vitals').run();
  const insert = db.prepare("INSERT INTO health_vitals (user_id, type, value_num, unit, measured_at, visibility) VALUES (?, ?, 1, ?, ?, 'private')");
  for (const day of ['01', '02', '03', '04']) insert.run(PARENT, 'weight', 'kg', `2026-01-${day}T07:00`);
  insert.run(PARENT, 'spo2', '%', '2026-02-01T07:00');
  const days = (/** @type {any} */ body) => body.data.map((/** @type {any} */ r) => r.measured_at.slice(0, 10));

  assert.deepEqual(days(await get(PARENT, '/health/vitals?latest=1')), ['2026-02-01', '2026-01-04']);
  assert.deepEqual(days(await get(PARENT, '/health/vitals?latest=1&from=2026-01-02&to=2026-01-02~')), ['2026-02-01', '2026-01-04', '2026-01-02']);
  const typed = await get(PARENT, '/health/vitals?type=weight&latest=2');
  assert.deepEqual(days(typed), ['2026-01-04', '2026-01-03']);
  assert.deepEqual(typed.unit_counts, [{ type: 'weight', unit: 'kg', count: 4 }]);
  assert.deepEqual(Object.keys(await get(PARENT, '/health/vitals?from=2026-01-03')), ['data']);
});

// The unit counts walk every reading of the person: from the index alone, not the table.
test('latest: the unit counts are answered by the index', async () => {
  const sql = /** @type {string[]} */ ([]);
  const prepare = db.prepare;
  db.prepare = (/** @type {string} */ text) => { sql.push(text); return prepare.call(db, text); };
  try { await get(PARENT, `/health/vitals?user_id=${PARENT}&latest=16`); } finally { db.prepare = prepare; }
  const counts = sql.find((text) => text.includes('GROUP BY v.type, v.unit'));
  const [step] = db.prepare(`EXPLAIN QUERY PLAN ${counts}`).all(PARENT);
  assert.match(String(/** @type {any} */ (step).detail), /USING COVERING INDEX idx_health_vitals_user_type/);
});
