/**
 * Test: die Fensterleser setzen eine Serie nahe am Fenster ein, nicht an
 * DTSTART (#2341, #2226).
 *
 * `GET /calendar` reicht `expandAndResolveEventRows()` ohne Optionen weiter,
 * also mit der Standardgrenze von 1000 Schleifenschritten. Gezaehlt wurde ab
 * DTSTART: eine taegliche Serie, die vor mehr als gut 1000 Tagen begann, kam
 * nie im Fenster an und fehlte in der Kalenderansicht ganz. Dashboard und
 * `/calendar/upcoming` reichen die grosse Grenze herein und zeigten sie - nur
 * langsam, weil jeder Aufruf alle Vorkommen seit DTSTART durchlief.
 *
 * Jetzt springt die Expansion bis kurz vor das Fenster (`resumeAtWindow`,
 * derselbe Sprung wie fuer die Countdowns, #1998), mit COUNT samt dem Stand
 * des Zaehlers (`resumeCountedSeries`).
 * Festgenagelt wird die AEQUIVALENZ: fuer jede Regelart liefert der Leser
 * dieselben Vorkommen wie eine Expansion ohne Sprung mit der grossen Grenze -
 * auch an den Raendern (mehrtaegige Termine, die vor dem Fenster beginnen,
 * Serien in anderen Zonen, UNTIL, COUNT).
 *
 * Ausfuehren: npm run test:calendar-window-resume
 */

process.env.TZ = process.env.TZ || 'UTC';
process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';

import test from 'node:test';
import assert from 'node:assert/strict';

const db = (await import('../server/db.js')).get();
const { expandAndResolveEventRows } = await import('../server/services/calendar-event-reader.js');
const { MAX_EXPANSION_ITERATIONS } = await import('../server/services/calendar-events.js');

db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('admin','Admin','x','admin')").run();
db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('household_timezone', 'Europe/Berlin')").run();

function insertSeries({ title, start, end = null, tzid = null, allDay = 0, rule }) {
  const id = db.prepare(`
    INSERT INTO calendar_events
      (title, start_datetime, end_datetime, all_day, tzid, recurrence_rule,
       created_by, color, icon, visibility)
    VALUES (?, ?, ?, ?, ?, ?, 1, '#007AFF', 'calendar', 'all')
  `).run(title, start, end, allDay, tzid, rule).lastInsertRowid;
  return db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id);
}

const starts = (rows) => rows.map((row) => `${row.id}@${row.start_datetime}`);
// So liest GET /calendar (server/routes/calendar/read.js): keine Optionen.
const reader = (rows, from, to) => starts(expandAndResolveEventRows(db, rows, from, to));
// Die Referenz: ab DTSTART, ohne Sprung, mit der grossen Grenze.
const reference = (rows, from, to) => starts(expandAndResolveEventRows(db, rows, from, to, {
  expansion: { maxIterations: MAX_EXPANSION_ITERATIONS, resumeAtWindow: false },
}));

test('eine taegliche Serie von 2020 steht im November 2026 im Kalender', () => {
  const daily = insertSeries({
    title: 'Daily since 2020', start: '2020-01-06T08:00:00Z', end: '2020-01-06T08:30:00Z',
    tzid: 'Europe/Berlin', rule: 'FREQ=DAILY',
  });
  const got = reader([daily], '2026-11-01', '2026-11-30');
  assert.equal(got.length, 30, `${got.length} Vorkommen statt 30 - die Serie kam nie im Fenster an`);
  assert.deepEqual(got, reference([daily], '2026-11-01', '2026-11-30'));
  // Der Sprung selbst, nicht nur die grosse Grenze: mit 1000 Schritten, wie
  // vorher, kommt die Serie nur an, wenn die Schleife kurz vor dem Fenster
  // einsetzt - die Arbeit haengt am Fenster, nicht am Alter der Serie.
  const small = starts(expandAndResolveEventRows(db, [daily], '2026-11-01', '2026-11-30', {
    expansion: { maxIterations: 1000 },
  }));
  assert.deepEqual(small, got);
});

const SERIES = [
  { title: 'daily, timed, Berlin', start: '2019-03-04T07:00:00Z', end: '2019-03-04T08:00:00Z', tzid: 'Europe/Berlin', rule: 'FREQ=DAILY' },
  { title: 'daily, naive wall clock', start: '2019-03-04T23:30', end: '2019-03-04T23:45', rule: 'FREQ=DAILY' },
  { title: 'every 3 days', start: '2018-05-01T10:00:00Z', end: '2018-05-01T11:00:00Z', tzid: 'Europe/Berlin', rule: 'FREQ=DAILY;INTERVAL=3' },
  { title: 'weekdays', start: '2017-01-02T06:00:00Z', end: '2017-01-02T06:30:00Z', tzid: 'Europe/Berlin', rule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' },
  { title: 'daily on weekdays', start: '2017-01-02T06:00:00Z', end: '2017-01-02T06:30:00Z', tzid: 'Europe/Berlin', rule: 'FREQ=DAILY;BYDAY=MO,WE,FR' },
  { title: 'every second week', start: '2016-02-03T17:00:00Z', end: '2016-02-03T18:00:00Z', tzid: 'Europe/Berlin', rule: 'FREQ=WEEKLY;INTERVAL=2' },
  { title: 'monthly on the 31st', start: '2015-01-31T09:00:00Z', end: '2015-01-31T10:00:00Z', tzid: 'Europe/Berlin', rule: 'FREQ=MONTHLY' },
  { title: 'second Tuesday', start: '2015-01-13T18:00:00Z', end: '2015-01-13T19:00:00Z', tzid: 'Europe/Berlin', rule: 'FREQ=MONTHLY;BYDAY=2TU' },
  { title: 'yearly birthday', start: '1950-11-03', end: '1950-11-03', allDay: 1, rule: 'FREQ=YEARLY' },
  { title: 'four-day all-day block, weekly', start: '2018-01-04', end: '2018-01-08', allDay: 1, rule: 'FREQ=WEEKLY' },
  { title: 'six-day all-day block, daily', start: '2018-01-04', end: '2018-01-10', allDay: 1, rule: 'FREQ=DAILY' },
  { title: 'sixteen-day all-day block, weekly', start: '2018-01-04', end: '2018-01-20', allDay: 1, rule: 'FREQ=WEEKLY' },
  { title: 'Los Angeles late evening', start: '2019-06-05T06:30:00Z', end: '2019-06-05T07:00:00Z', tzid: 'America/Los_Angeles', rule: 'FREQ=DAILY' },
  { title: 'Tokyo early morning', start: '2019-06-04T16:00:00Z', end: '2019-06-04T17:00:00Z', tzid: 'Asia/Tokyo', rule: 'FREQ=DAILY' },
  { title: 'ends inside the window', start: '2019-01-01T08:00:00Z', end: '2019-01-01T09:00:00Z', tzid: 'Europe/Berlin', rule: 'FREQ=DAILY;UNTIL=20261115T235959Z' },
  { title: 'ended before the window', start: '2019-01-01T08:00:00Z', end: '2019-01-01T09:00:00Z', tzid: 'Europe/Berlin', rule: 'FREQ=DAILY;UNTIL=20251231T235959Z' },
  { title: 'COUNT reaches the window', start: '2020-01-01T08:00:00Z', end: '2020-01-01T09:00:00Z', tzid: 'Europe/Berlin', rule: 'FREQ=DAILY;COUNT=2500' },
];

for (const spec of SERIES) {
  test(`gleich wie ab DTSTART: ${spec.title}`, () => {
    const row = insertSeries(spec);
    for (const [from, to] of [['2026-11-01', '2026-11-30'], ['2026-11-07', '2026-11-07'], ['2026-03-29', '2026-03-29']]) {
      assert.deepEqual(reader([row], from, to), reference([row], from, to), `${from}..${to}`);
    }
  });
}

test('der vierttaegige Block, der vor dem Fenster beginnt, ragt weiter hinein', () => {
  const block = insertSeries({ title: 'block', start: '2018-01-04', end: '2018-01-08', allDay: 1, rule: 'FREQ=WEEKLY' });
  // 2026-11-05 ist ein Donnerstag: der Block vom 05.11. laeuft bis 09.11.
  assert.deepEqual(reader([block], '2026-11-08', '2026-11-08'), [`${block.id}@2026-11-05`]);
});

test('ein beliebig weites Fenster bleibt je Serie bei der Standardgrenze', () => {
  // GET /calendar nimmt from/to ungeprueft. Die grosse Grenze haette einer
  // taeglichen Serie ueber 1900..2200 bis zu 100000 Schritte und Zeilen je
  // Anfrage erlaubt; mit dem Sprung reicht die Standardgrenze fuer jedes
  // Fenster bis gut 1000 Tage, und weiter gehen nur Serien mit COUNT - bis zu
  // ihrem COUNT, den sie selbst begrenzen.
  const daily = insertSeries({
    title: 'Daily wide', start: '2020-01-06T08:00:00Z', end: '2020-01-06T08:30:00Z',
    tzid: 'Europe/Berlin', rule: 'FREQ=DAILY',
  });
  const rows = reader([daily], '1900-01-01', '2200-12-31');
  assert.ok(rows.length > 0 && rows.length <= 1000, `${rows.length} Vorkommen aus einem 300-Jahre-Fenster`);
});

// --------------------------------------------------------------------------
// COUNT: the loop starts near the window here too, with the number of
// occurrences before it computed (`resumeCountedSeries`).
// --------------------------------------------------------------------------
const { expandRecurringEvents, occurrenceSlotOf } = await import('../server/services/calendar-events.js');
const { shiftDateKey } = await import('../server/utils/timezone.js');

/** @param {any} row @param {string} from @param {string} to @param {any} options */
const expandOne = (row, from, to, options) => expandRecurringEvents([row], from, to, null, options)
  .map((/** @type {any} */ e) => [e.start_datetime, e.end_datetime, e.is_series_start, e.is_recurring_instance, occurrenceSlotOf(e)?.day]);

test('a COUNT series gives the same occurrences with and without the jump', () => {
  const rules = [];
  for (const interval of [1, 2, 3, 5]) {
    rules.push(`FREQ=DAILY;INTERVAL=${interval}`, `FREQ=WEEKLY;INTERVAL=${interval}`, `FREQ=MONTHLY;INTERVAL=${interval}`, `FREQ=YEARLY;INTERVAL=${interval}`);
    for (const days of ['MO', 'MO,TU,WE,TH,FR', 'SU,WE', 'SA,SA,TU']) {
      rules.push(`FREQ=WEEKLY;BYDAY=${days};INTERVAL=${interval}`, `FREQ=DAILY;BYDAY=${days};INTERVAL=${interval}`, `FREQ=MONTHLY;BYDAY=${days};INTERVAL=${interval}`);
    }
    for (const days of ['1MO', '2TU', '4FR', '-1SU']) rules.push(`FREQ=MONTHLY;BYDAY=${days};INTERVAL=${interval}`);
    rules.push(`FREQ=MONTHLY;BYMONTHDAY=-1;INTERVAL=${interval}`, `FREQ=MONTHLY;BYMONTHDAY=-1;BYDAY=FR;INTERVAL=${interval}`);
  }
  const clocks = [
    { all_day: 0, time: 'T23:30:00Z', tzid: null },
    { all_day: 0, time: 'T03:30:00Z', tzid: 'America/New_York' },
    { all_day: 0, time: 'T23:30:00Z', tzid: 'Asia/Tokyo' },
    { all_day: 0, time: 'T10:00:00Z', tzid: 'No/Such_Zone' },
    { all_day: 1, time: '', tzid: null, days: 9 },
  ];
  const firstDays = ['2019-01-31', '2020-02-29', '2022-08-01'];
  const ends = [';COUNT=1', ';COUNT=7', ';COUNT=60', ';COUNT=400', ';COUNT=1500', ';COUNT=100000', ';COUNT=100000;UNTIL=20240310', ';COUNT=100000;UNTIL=20260304T120000Z', ';UNTIL=20240310'];
  let compared = 0;
  let filled = 0;
  for (const [r, rule] of rules.entries()) {
    for (const [s, start] of firstDays.entries()) {
      // Every rule meets three of the ends per start day, all nine over the three days.
      for (const e of [0, 3, 6].map((step) => (r + s + step) % ends.length)) {
        const end = ends[e];
        const clock = clocks[(r + s + e) % clocks.length];
        const row = {
          id: 1, tzid: clock.tzid, all_day: clock.all_day, recurrence_rule: rule + end,
          start_datetime: start + clock.time,
          end_datetime: clock.days ? shiftDateKey(start, clock.days) : null,
        };
        for (const [from, to] of [['2024-02-20', '2024-03-31'], ['2026-03-01', '2026-04-05']]) {
          const options = { windowZone: e % 2 ? 'Europe/Berlin' : null, maxIterations: MAX_EXPANSION_ITERATIONS };
          const want = expandOne(row, from, to, options);
          const got = expandOne(row, from, to, { ...options, resumeAtWindow: true });
          assert.deepEqual(got, want, `${JSON.stringify(row)} ${from} ${options.windowZone}`);
          compared++;
          if (want.length) filled++;
          // The countdown reader names its day instead of a window and drops what began earlier.
          const near = (/** @type {any} */ options) => expandOne(row, from, to, { maxIterations: MAX_EXPANSION_ITERATIONS, ...options })
            .filter((/** @type {any} */ e) => e[4] >= from);
          assert.deepEqual(
            near({ resumeNear: from }),
            near({}),
            `near ${JSON.stringify(row)} ${from}`,
          );
        }
      }
    }
  }
  assert.ok(filled > compared / 4 && filled < compared, `${filled} of ${compared} windows had occurrences`);
});

test('the cost of reading a series does not depend on how long ago it began', () => {
  const row = (/** @type {string} */ rule, start = '1760-01-01T10:00:00Z') => ({ id: 1, all_day: 0, tzid: null, start_datetime: start, end_datetime: null, recurrence_rule: rule });
  const options = { resumeAtWindow: true, maxIterations: MAX_EXPANSION_ITERATIONS };
  // Counted, not timed: every step of the loop asks the row for its rule.
  const steps = (/** @type {any} */ series) => {
    let asked = 0;
    const spy = new Proxy(series, { get: (target, key) => { if (key === 'recurrence_rule') asked++; return target[key]; } });
    expandRecurringEvents([spy], '2026-03-01', '2026-03-31', null, /** @type {any} */ (options));
    return asked;
  };
  for (const rule of [
    'FREQ=DAILY;COUNT=100000', 'FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR,SA,SU;COUNT=100000', 'FREQ=WEEKLY;BYDAY=MO,WE;COUNT=100000',
    'FREQ=MONTHLY;COUNT=100000', 'FREQ=MONTHLY;BYDAY=MO;COUNT=100000', 'FREQ=MONTHLY;BYDAY=2MO;COUNT=100000',
    'FREQ=DAILY;COUNT=100000;UNTIL=20200101', 'FREQ=DAILY;UNTIL=20200101',
  ]) {
    assert.ok(steps(row(rule)) < 200, `${rule}: ${steps(row(rule))} questions to the rule`);
  }
});

// Die Fensterabfrage liest ueber Indizes statt jeden je gespeicherten Termin.
const { eventWindowSql } = await import('../server/services/calendar-events.js');
const { getEventsOverlappingDays } = await import('../server/services/calendar-event-reader.js');
const plan = (/** @type {string} */ sql, /** @type {unknown[]} */ ...params) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`)
  .all(...params).map((/** @type {{ detail: string }} */ row) => row.detail).join('\n');

test('das Fenster findet, was hineinreicht, und liest nur das', () => {
  const single = (/** @type {string} */ title, /** @type {string} */ start, /** @type {string|null} */ end) => insertSeries({ title, start, end: /** @type {any} */ (end), rule: /** @type {any} */ (null) }).id;
  const longTrip = single('seit 2019 unterwegs', '2019-03-01T10:00', '2031-06-02T10:00');
  const margin = single('UTC-Tag daneben', '2031-05-31T23:00-05:00', null);
  const endless = single('ohne Ende, lange her', '2019-05-05T10:00', null);
  const over = single('lange vorbei', '2019-05-05T10:00', '2019-05-05T11:00');

  const found = (/** @type {{ endless?: boolean }} */ options = {}) => {
    const { sql, params } = eventWindowSql('2031-06-01', '2031-06-07', options);
    const query = `SELECT e.id FROM calendar_events e WHERE ${sql}`;
    assert.match(plan(query, ...params), /idx_calendar_single_end/);
    assert.doesNotMatch(plan(query, ...params), /SCAN e\b/);
    return new Set(db.prepare(query).all(...params).map((/** @type {{ id: number }} */ row) => row.id));
  };

  const overlap = found();
  assert.deepEqual([longTrip, margin, endless, over].map((/** @type {number} */ id) => overlap.has(id)), [true, true, false, false]);
  // GET /calendar liefert Termine ohne Ende von jeher, wie alt auch immer.
  assert.equal(found({ endless: true }).has(endless), true);
  const strip = getEventsOverlappingDays(db, { userId: 1, fromKey: '2031-06-01', days: 7 }).map((/** @type {any} */ row) => row.id);
  assert.equal(strip.includes(longTrip) && strip.includes(margin), true);
});

test('a day no month has is still found on the day SQLite reads it as', () => {
  // The API and a feed both let 2031-02-31 in; DATE() reads it as 3 March, and
  // with an offset the written text lies one more day before that.
  const add = (/** @type {string} */ start, /** @type {string} */ end) => insertSeries({ title: 'Tag ohne Monat', start, end: /** @type {any} */ (end), rule: /** @type {any} */ (null) }).id;
  const allDay = add('2031-02-31', '2031-02-31');
  const shifted = add('2031-02-31T23:00-05:00', '2031-02-31T23:30-05:00');
  const read = (/** @type {string} */ day) => getEventsOverlappingDays(db, { userId: 1, fromKey: day, days: 1 }).map((/** @type {any} */ row) => row.id);
  assert.equal(read('2031-03-03').includes(allDay), true);
  const { sql, params } = eventWindowSql('2031-03-04', '2031-03-04');
  const kept = db.prepare(`SELECT e.id FROM calendar_events e WHERE ${sql}`).all(...params).map((/** @type {{ id: number }} */ row) => row.id);
  assert.equal(kept.includes(shifted), true);
});

test('ein offenes oder unlesbares Ende der Frage schliesst nichts aus', () => {
  assert.deepEqual(eventWindowSql('abc', '9999-12-31', { reach: 'start' }).params, ['', '~']);
});
