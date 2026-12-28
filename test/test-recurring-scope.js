/**
 * Tests: Serientermin-Scope-Logik (public/utils/recurrence-scope.ts, #532)
 * Fokus:
 *  - truncateRuleBefore kürzt Serien per UNTIL (Vortag, inklusiv) und wirft
 *    bestehendes UNTIL/COUNT ab; Reihenfolge FREQ;INTERVAL;BYDAY;UNTIL.
 *  - Die gekürzte Regel entfernt in der echten Expansion genau die Vorkommen
 *    ab dem Grenzdatum (End-to-End gegen server/services/calendar-events.js).
 *  - shiftSeriesStart / shiftEndForStart erhalten die Verschiebung bzw. Dauer.
 *  - isLocalRecurringSeries / isExternalRecurringSeries trennen, WELCHE Serie
 *    sich überhaupt zerlegen lässt - daran hängt der Löschumfang (#880).
 * Rein im Node-Kontext (keine DOM-/i18n-Abhängigkeiten).
 * Ausführen: node test/test-recurring-scope.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getSupportedLocales } from '../public/i18n.js';
import { readFileSync, readdirSync } from 'node:fs';

const recurrenceScope = await import('../public/utils/recurrence-scope.ts');
const { truncateRuleBefore, shiftSeriesStart, shiftSeriesEnd, shiftEndForStart,
        isLocalRecurringSeries, isExternalRecurringSeries, canOverrideCalendarOccurrence,
        followingMeansWholeSeries, requiresWholeSeriesConfirmation } = recurrenceScope;
const { expandRecurringEvents } = await import('../server/services/calendar-events.js');
const { setDisplayTimeZone } = await import('../public/shared/timezone.ts');

test('outbound-local occurrence editing uses legacy detach and carries provider targets', async () => {
  const calls = [];
  const event = { id: 9, series_id: 9, recurrence_id: '2026-10-03',
    recurrence_rule: 'FREQ=DAILY', is_local_recurring_series: true,
    can_override_occurrence: false, can_detach_occurrence: true };
  const api = {
    post: async (path, body) => { calls.push({ path, body }); return { data: { id: 10 } }; },
    put: async () => { throw new Error('Linked endpoint is forbidden'); },
  };
  const result = await recurrenceScope.requestCalendarOccurrenceMutation({
    api, event, scope: 'this', body: { title: 'Moved', target_google_calendar_id: 'family' },
  });
  assert.equal(result.data.id, 10);
  assert.deepEqual(calls, [
    { path: '/calendar', body: { title: 'Moved', target_google_calendar_id: 'family', recurrence_rule: null } },
    { path: '/calendar/9/exceptions', body: { recurrence_id: '2026-10-03', date: '2026-10-03' } },
  ]);
  assert.equal(recurrenceScope.requiresWholeSeriesConfirmation(event), false);
});

test('outbound-local occurrence deletion uses EXDATE and following uses legacy truncation', async () => {
  const calls = [];
  const event = { id: 9, series_id: 9, recurrence_id: '2026-10-03',
    recurrence_rule: 'FREQ=DAILY', is_recurring_instance: 1, is_series_start: 0,
    can_detach_occurrence: true, can_override_occurrence: false };
  const api = Object.fromEntries(['post', 'put', 'delete'].map((method) => [method,
    async (...args) => calls.push([method, ...args])]));
  await recurrenceScope.requestCalendarOccurrenceDelete({ api, event, scope: 'this', keepalive: true });
  await recurrenceScope.requestCalendarOccurrenceDelete({ api, event, scope: 'following', keepalive: true });
  await recurrenceScope.requestCalendarOccurrenceDelete({ api, event: { ...event, is_series_start: 1 }, scope: 'following' });
  assert.deepEqual(calls, [
    ['post', '/calendar/9/exceptions', { recurrence_id: '2026-10-03', date: '2026-10-03' }, { keepalive: true }],
    ['put', '/calendar/9', { recurrence_rule: 'FREQ=DAILY;UNTIL=20261002' }, { keepalive: true }],
    ['delete', '/calendar/9', { keepalive: false }],
  ]);
  assert.throws(() => recurrenceScope.requestCalendarOccurrenceDelete({ api, event, scope: 'typo' }), TypeError);
  assert.equal(calls.length, 3, 'unknown scope must not delete the whole series');
});

test('outbound-local following edit truncates before creating the provider-targeted successor', async () => {
  const calls = [];
  const event = { id: 9, series_id: 9, recurrence_id: '2026-10-03',
    recurrence_rule: 'FREQ=DAILY', is_recurring_instance: 1, is_series_start: 0,
    can_detach_occurrence: true, can_override_occurrence: false };
  const body = { title: 'Successor', recurrence_rule: 'FREQ=WEEKLY', target_outlook_account_id: 2,
    target_outlook_calendar_id: 'family', start_datetime: '2026-10-03T12:00' };
  const api = {
    put: async (...args) => calls.push(['put', ...args]),
    post: async (...args) => { calls.push(['post', ...args]); return { data: { id: 10 } }; },
  };
  const result = await recurrenceScope.requestCalendarOccurrenceMutation({ api, event, scope: 'following', body });
  assert.equal(result.data.id, 10);
  assert.deepEqual(calls, [
    ['put', '/calendar/9', { recurrence_rule: 'FREQ=DAILY;UNTIL=20261002' }],
    ['post', '/calendar', body],
  ]);
});

// --- Schluessel in Format A (#2034) ---

test('Format A: der Browser reicht jede der drei Formen unveraendert und kodiert zurueck', () => {
  for (const recurrenceId of ['2035-06-12', '2035-06-12T06:30:00Z', '2035-06-11T23:30:00']) {
    const event = { id: 9, series_id: 9, recurrence_id: recurrenceId };
    const target = recurrenceScope.calendarOccurrenceDeleteTarget(event, 'this');
    assert.equal(target.path, `/calendar/9/occurrences/${encodeURIComponent(recurrenceId)}`);
    assert.equal(decodeURIComponent(target.path.split('/').pop()), recurrenceId);
  }
  assert.throws(
    () => recurrenceScope.calendarOccurrenceDeleteTarget({ series_id: 9, recurrence_id: '2035-06-12T06:30' }, 'this'),
    TypeError,
  );
});

test('Format A: der Ausweichweg schickt die Ausnahme als recurrence_id und schneidet am Serientag', async () => {
  const calls = [];
  // Los Angeles 23:30 am 18.06. = 06:30Z am 19.06.: der Serientag ist der 18.06.
  const event = { id: 9, series_id: 9, recurrence_id: '2035-06-19T06:30:00Z',
    start_datetime: '2035-06-19T06:30:00Z', tzid: 'America/Los_Angeles',
    recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO', is_recurring_instance: 1, is_series_start: 0,
    can_detach_occurrence: true, can_override_occurrence: false };
  const api = Object.fromEntries(['post', 'put', 'delete'].map((method) => [method,
    async (...args) => calls.push([method, ...args])]));
  await recurrenceScope.requestCalendarOccurrenceDelete({ api, event, scope: 'this' });
  await recurrenceScope.requestCalendarOccurrenceDelete({ api, event, scope: 'following' });
  assert.deepEqual(calls, [
    ['post', '/calendar/9/exceptions', { recurrence_id: '2035-06-19T06:30:00Z' }, { keepalive: false }],
    // UNTIL auf dem LA-Vortag (17.06.), nicht auf dem UTC-Vortag (18.06.):
    // sonst bliebe das gewaehlte Vorkommen in der alten Serie stehen.
    ['put', '/calendar/9', { recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO;UNTIL=20350617' }, { keepalive: false }],
  ]);
});

test('Format A: recurrenceSeriesDay liest den Serientag je Form', () => {
  const day = recurrenceScope.recurrenceSeriesDay;
  assert.equal(day({ recurrence_id: '2035-06-12' }), '2035-06-12');
  assert.equal(day({ recurrence_id: '2035-06-11T23:30:00' }), '2035-06-11');
  assert.equal(day({ recurrence_id: '2035-06-12T06:30:00Z', tzid: 'America/Los_Angeles' }), '2035-06-11');
  assert.equal(day({ recurrence_id: '2026-01-07T23:00:00Z', tzid: 'Asia/Tokyo' }), '2026-01-08');
  // Ohne tzid, Start mit Offset: der Tag des gespeicherten Starts.
  assert.equal(day({ recurrence_id: '2035-11-06T00:30:00Z', start_datetime: '2035-11-05T19:30:00-05:00' }), '2035-11-05');
  assert.equal(day({ recurrence_id: '2035-11-06T00:30:00Z', start_datetime: '2035-11-06T00:30:00Z' }), '2035-11-06');
});

// Der Server-Validator, gegen den gekürzte Regeln bestehen müssen.
const RRULE_RE = /^(FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(;INTERVAL=\d{1,2})?(;BYDAY=[A-Z,]{2,}(,[A-Z]{2})*)?(;(UNTIL=\d{8}(T\d{6}Z)?|COUNT=\d{1,4}))?)?$/;

// --- truncateRuleBefore ---

test('truncateRuleBefore: setzt UNTIL auf den Vortag (inklusive Grenze)', () => {
  assert.equal(
    truncateRuleBefore('FREQ=WEEKLY', '2026-07-19'),
    'FREQ=WEEKLY;UNTIL=20260718'
  );
});

test('truncateRuleBefore: erhält INTERVAL und BYDAY in kanonischer Reihenfolge', () => {
  assert.equal(
    truncateRuleBefore('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH', '2026-07-20'),
    'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;UNTIL=20260719'
  );
});

test('truncateRuleBefore: wirft bestehendes UNTIL/COUNT ab', () => {
  assert.equal(
    truncateRuleBefore('FREQ=DAILY;UNTIL=20261231T235959Z', '2026-07-10'),
    'FREQ=DAILY;UNTIL=20260709'
  );
  assert.equal(
    truncateRuleBefore('FREQ=DAILY;COUNT=10', '2026-07-10'),
    'FREQ=DAILY;UNTIL=20260709'
  );
});

test('truncateRuleBefore: INTERVAL=1 wird weggelassen (wie beim UI-Builder)', () => {
  assert.equal(truncateRuleBefore('FREQ=DAILY;INTERVAL=1', '2026-07-10'), 'FREQ=DAILY;UNTIL=20260709');
});

test('truncateRuleBefore: Ergebnis besteht den Server-RRULE-Validator', () => {
  for (const rule of ['FREQ=DAILY', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR', 'FREQ=MONTHLY;COUNT=5']) {
    const out = truncateRuleBefore(rule, '2026-08-15');
    assert.ok(RRULE_RE.test(out), `ungültige Regel: ${out}`);
  }
});

test('truncateRuleBefore: null bei fehlender Regel oder ungültigem Datum', () => {
  assert.equal(truncateRuleBefore('', '2026-07-19'), null);
  assert.equal(truncateRuleBefore('FREQ=DAILY', 'kaputt'), null);
  assert.equal(truncateRuleBefore('FREQ=DAILY', ''), null);
});

// --- End-to-End: gekürzte Regel entfernt Vorkommen ab Grenzdatum ---

test('gekürzte Serie: Vorkommen ab Grenzdatum entfallen, davor bleiben', () => {
  const base = {
    id: 1,
    title: 'Standup',
    start_datetime: '2026-07-06T09:00',
    end_datetime: '2026-07-06T09:15',
    all_day: 0,
  };
  // Wöchentlich montags ab 06.07.; „dieser und folgende" ab dem 20.07. löschen.
  const truncated = truncateRuleBefore('FREQ=WEEKLY', '2026-07-20');
  const dates = expandRecurringEvents(
    [{ ...base, recurrence_rule: truncated }],
    '2026-07-01', '2026-08-31'
  ).map((e) => e.start_datetime.slice(0, 10));
  assert.deepEqual(dates, ['2026-07-06', '2026-07-13']); // 20.07. und später entfallen
});

// --- shiftSeriesStart: Delta auf den Master anwenden ---

test('shiftSeriesStart: nur Titel geändert (kein Zeitversatz) → Master-Start unverändert', () => {
  // Instanz #3 geöffnet, Zeit unverändert → Master behält seinen DTSTART.
  assert.equal(
    shiftSeriesStart('2026-07-06T09:00', '2026-07-20T09:00', '2026-07-20T09:00', false),
    '2026-07-06T09:00'
  );
});

test('shiftSeriesStart: Uhrzeit verschoben → gleiche Verschiebung am Master', () => {
  assert.equal(
    shiftSeriesStart('2026-07-06T09:00', '2026-07-20T09:00', '2026-07-20T10:30', false),
    '2026-07-06T10:30'
  );
});

test('shiftSeriesStart: ganztägig, um zwei Tage verschoben', () => {
  assert.equal(
    shiftSeriesStart('2026-07-06', '2026-07-20', '2026-07-22', true),
    '2026-07-08'
  );
});

// --- shiftEndForStart: Dauer erhalten ---

test('shiftEndForStart: Dauer bleibt am neuen Start erhalten', () => {
  assert.equal(
    shiftEndForStart('2026-07-06T10:30', '2026-07-20T10:30', '2026-07-20T11:00', false),
    '2026-07-06T11:00'
  );
});

test('shiftEndForStart: ohne Ende → null', () => {
  assert.equal(shiftEndForStart('2026-07-06T10:30', '2026-07-20T10:30', null, false), null);
});

test('shiftEndForStart: ganztägig mehrtägig, Dauer in Tagen erhalten', () => {
  assert.equal(
    shiftEndForStart('2026-07-08', '2026-07-22', '2026-07-24', true),
    '2026-07-10'
  );
});

// --- shiftEndForStart: the night of a clock change (#3918) ---
// The clock changes on other nights in Europe and in North America, so every case runs in a zone on
// each side of UTC, whatever TZ the suite itself runs under.
for (const [zone, spring, autumn] of /** @type {[string, string[], string[]][]} */ ([
  ['Europe/Berlin', ['2026-03-28', '2026-03-29'], ['2026-10-24', '2026-10-25']],
  ['America/New_York', ['2026-03-07', '2026-03-08'], ['2026-10-31', '2026-11-01']],
])) {
  test(`shiftEndForStart keeps the two times of the form across a clock change (#3918, ${zone})`, () => {
    const before = process.env.TZ;
    process.env.TZ = zone;
    try {
      for (const [from, to] of [spring, autumn]) {
        assert.equal(shiftEndForStart('2026-09-12T23:00', `${from}T23:00`, `${to}T07:00`, false), '2026-09-13T07:00', from);
        // The other way round: the new start of the series is the night of the change itself.
        assert.equal(shiftEndForStart(`${from}T23:00`, '2026-09-12T23:00', '2026-09-13T07:00', false), `${to}T07:00`, from);
        // Over several days.
        assert.equal(shiftEndForStart('2026-09-12T23:00', `${from}T23:00`, `${to.slice(0, 8)}${String(Number(to.slice(8)) + 2).padStart(2, '0')}T07:00`, false), '2026-09-15T07:00', from);
        assert.equal(shiftEndForStart('2026-09-12', from, to, true), '2026-09-13', from);
      }
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });
}

// What the server hands the form for such a night depends on its own zone and on how the series is
// stored. Whatever it shows, a length nobody touched stays the length of the series.
test('shiftSeriesEnd: an untouched length is the one of the series, for every stored form and server zone (#3918)', async () => {
  const { expandRecurringEvents } = await import('../server/services/calendar-events.js');
  const { setDisplayTimeZone, wallInZone } = await import('../public/shared/timezone.ts');
  const before = process.env.TZ;
  const shownEnds = new Set();
  setDisplayTimeZone('Europe/Berlin');
  try {
    for (const serverZone of ['UTC', 'Europe/Berlin']) for (const [day, next] of [['2026-10-24', '2026-10-25'], ['2027-03-27', '2027-03-28']]) {
      process.env.TZ = serverZone;
      for (const [start_datetime, end_datetime, tzid] of /** @type {[string, string, string | null][]} */ ([
        ['2026-09-12T23:00', '2026-09-13T07:00', null],
        ['2026-09-12T21:00:00Z', '2026-09-13T05:00:00Z', 'Europe/Berlin'],
        ['2026-09-12T21:00:00Z', '2026-09-13T05:00:00Z', null],
      ])) {
        const master = { id: 1, start_datetime, end_datetime, tzid, recurrence_rule: 'FREQ=WEEKLY' };
        const [night] = /** @type {any[]} */ (expandRecurringEvents(/** @type {any} */ ([master]), day, next, null, { householdZone: 'Europe/Berlin' }))
          .filter((e) => wallInZone(e.start_datetime, null).startsWith(day));
        const shown = { allDay: false, start: wallInZone(night.start_datetime, null), end: wallInZone(night.end_datetime, null) };
        shownEnds.add(shown.end.slice(11));
        const name = `${serverZone}, ${start_datetime}, ${tzid}, ${day}`;
        const end = (/** @type {any} */ edited) => shiftSeriesEnd('2026-09-12T23:00', shown, edited, master);
        assert.equal(end(shown), '2026-09-13T07:00', name);
        // The end follows a moved start by the shown length: still nobody chose another one.
        const earlier = (/** @type {string} */ wall) => new Date(Date.parse(`${wall}Z`) - 3600000).toISOString().slice(0, 16);
        assert.equal(end({ allDay: false, start: earlier(shown.start), end: earlier(shown.end) }), '2026-09-13T07:00', name);
        // A length typed in the form counts as it stands there.
        assert.equal(end({ allDay: false, start: `${day}T23:00`, end: `${next}T09:15` }), '2026-09-13T09:15', name);
      }
    }
    assert.deepEqual([...shownEnds].sort(), ['06:00', '07:00', '08:00'], 'the nights really differ');
  } finally {
    setDisplayTimeZone(null);
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

// Neither rule is right everywhere, because the form does not know the zone of the server. What it must
// not do is spoil a series the plain elapsed length (the rule before #3918) had right. Measured on an
// ordinary night after saving: server zone x stored form x first night x opened night x edit.
test('shiftSeriesEnd: no series ends up worse than with the elapsed length of the form (#3918)', async () => {
  const { expandRecurringEvents } = await import('../server/services/calendar-events.js');
  const { setDisplayTimeZone, wallInZone } = await import('../public/shared/timezone.ts');
  const HOUR = 3600000;
  const ms = (/** @type {string} */ wall) => Date.parse(`${wall}Z`);
  const plus = (/** @type {string} */ wall, /** @type {number} */ hours) => new Date(ms(wall) + hours * HOUR).toISOString().slice(0, 16);
  /** @typedef {{ start: string, end: string }} Span */
  const length = (/** @type {Span} */ span) => ms(span.end) - ms(span.start);
  const moved = (/** @type {number} */ hours) => (/** @type {Span} */ span) => ({ start: plus(span.start, hours), end: plus(span.end, hours) });
  const edits = [
    moved(0), moved(24), moved(7 * 24), moved(-1),
    (/** @type {Span} */ span) => ({ start: span.start, end: `${span.end.slice(0, 11)}09:15` }),
    (/** @type {Span} */ span) => ({ start: `${span.start.slice(0, 11)}22:00`, end: span.end }),
  ];
  const before = process.env.TZ;
  /** The occurrence of `day` as the form shows it. @returns {Span | undefined} */
  const shownOn = (/** @type {any} */ master, /** @type {string} */ serverZone, /** @type {string} */ day) => {
    process.env.TZ = serverZone;
    const around = [-24, 24].map((hours) => plus(`${day}T00:00`, hours).slice(0, 10));
    const all = /** @type {any[]} */ (expandRecurringEvents(/** @type {any} */ ([master]), around[0], around[1], null, { householdZone: 'Europe/Berlin' }));
    process.env.TZ = 'Europe/Berlin';
    return all.map((e) => ({ start: wallInZone(e.start_datetime, null), end: wallInZone(e.end_datetime, null) }))
      .find((span) => span.start.startsWith(day));
  };
  const ordinary = (/** @type {any} */ master, /** @type {string} */ serverZone) => {
    for (let i = 0; i < 8; i++) {
      const span = shownOn(master, serverZone, `2027-01-${16 + i}`);
      if (span) return span;
    }
    return undefined;
  };
  let measured = 0;
  let better = 0;
  const worse = [];
  setDisplayTimeZone('Europe/Berlin');
  try {
    process.env.TZ = 'Europe/Berlin';
    for (const serverZone of ['UTC', 'Europe/Berlin']) for (const form of ['naive', 'tzid', 'utc'])
      for (const first of ['2026-09-12', '2026-10-17', '2026-10-24', '2026-03-28'])
        for (const night of ['2026-11-14', '2026-10-24', '2027-03-27', first]) for (const [index, edit] of edits.entries()) {
          const [start_datetime, end_datetime] = [`${first}T23:00`, plus(`${first}T23:00`, 8)]
            .map((wall) => (form === 'naive' ? wall : new Date(wall).toISOString()));
          const master = { id: 1, all_day: 0, recurrence_rule: 'FREQ=WEEKLY', tzid: form === 'tzid' ? 'Europe/Berlin' : null, start_datetime, end_datetime };
          const shown = shownOn(master, serverZone, night);
          const usual = ordinary(master, serverZone);
          if (!shown || !usual) continue;
          const edited = edit(shown);
          const wanted = length(edited) === length(shown) ? length(usual) : length(edited);
          const start = shiftSeriesStart(start_datetime, shown.start, edited.start, false, 'FREQ=WEEKLY', 'FREQ=WEEKLY', master.tzid);
          const elapsed = Date.parse(edited.end) - Date.parse(edited.start);
          const plain = wallInZone(new Date(Date.parse(start) + elapsed).toISOString(), null);
          const end = shiftSeriesEnd(start, { allDay: false, ...shown }, { allDay: false, ...edited }, master);
          const right = (/** @type {string | null} */ saved) => {
            const after = ordinary({ ...master, start_datetime: start, end_datetime: saved }, serverZone);
            return Boolean(after) && length(/** @type {Span} */ (after)) === wanted;
          };
          measured += 1;
          if (right(plain) && !right(end)) worse.push([serverZone, form, first, night, index, plain, end].join(' '));
          if (!right(plain) && right(end)) better += 1;
        }
    assert.equal(measured, 564);
    assert.deepEqual(worse, []);
    assert.ok(better >= 86, `and the nights of #3918 are right: ${better}`);
  } finally {
    setDisplayTimeZone(null);
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

// Without a zone there is only the clock: the zone of the server process must not decide (#3970).
test('a series without a zone ends at the same time on the clock in every night and server zone (#3970)', async () => {
  const { expandRecurringEvents } = await import('../server/services/calendar-events.js');
  const before = process.env.TZ;
  try {
    for (const serverZone of ['UTC', 'Europe/Berlin', 'America/New_York']) {
      process.env.TZ = serverZone;
      for (const [first, day, last] of [
        ['2026-10-24T23:00', '2026-11-14', '2026-11-15T07:00'],
        ['2026-09-12T23:00', '2026-10-24', '2026-10-25T07:00'],
        ['2026-09-12T23:00', '2027-03-27', '2027-03-28T07:00'],
      ]) {
        const end_datetime = `${first.slice(0, 8)}${Number(first.slice(8, 10)) + 1}T07:00`;
        const master = { id: 1, all_day: 0, tzid: null, start_datetime: first, end_datetime, recurrence_rule: 'FREQ=WEEKLY' };
        const [shown] = /** @type {any[]} */ (expandRecurringEvents(/** @type {any} */ ([master]), day, day, null, { householdZone: 'Europe/Berlin' }));
        assert.deepEqual([shown.start_datetime, shown.end_datetime], [`${day}T23:00`, last], `${serverZone}, ${first}`);
      }
    }
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test('shiftSeriesEnd: without a zone the end typed in the form is the end of the series, in any night (#3970, #4051)', async () => {
  const { setDisplayTimeZone } = await import('../public/shared/timezone.ts');
  setDisplayTimeZone('Europe/Berlin');
  try {
    // The series begins in the hour the clock change repeats; the occurrence of 27 October is open.
    const master = { start_datetime: '2026-10-25T02:30', end_datetime: '2026-10-25T03:30', tzid: null };
    const shown = { allDay: false, start: '2026-10-27T02:30', end: '2026-10-27T03:30' };
    // Synced in with its instants, it must not end before its start either.
    const stored = { start_datetime: '2026-10-25T00:30:00Z', end_datetime: '2026-10-25T02:30:00Z', tzid: 'Europe/Berlin' };
    for (const time of ['03:00', '03:10', '03:29']) {
      assert.equal(shiftSeriesEnd(master.start_datetime, shown, { ...shown, end: `2026-10-27T${time}` }, stored), `2026-10-25T${time}`);
    }
    for (const time of ['03:00', '03:10', '03:29', '03:30', '04:15']) {
      assert.equal(shiftSeriesEnd(master.start_datetime, shown, { ...shown, end: `2026-10-27T${time}` }, master), `2026-10-25T${time}`);
    }
    const night = { start_datetime: '2026-10-24T23:00', end_datetime: '2026-10-25T07:00', tzid: null };
    const open = { allDay: false, start: '2026-11-14T23:00', end: '2026-11-15T07:00' };
    assert.equal(shiftSeriesEnd(night.start_datetime, open, { ...open, end: '2026-11-15T08:15' }, night), '2026-10-25T08:15');
  } finally {
    setDisplayTimeZone(null);
  }
});

test('an end that is a day without a time stays that day in every occurrence and for the whole series (#4051)', async () => {
  const { expandRecurringEvents } = await import('../server/services/calendar-events.js');
  const master = { id: 1, all_day: 0, tzid: null, start_datetime: '2026-10-24T12:00', end_datetime: '2026-10-24', recurrence_rule: 'FREQ=WEEKLY' };
  const [shown] = /** @type {any[]} */ (expandRecurringEvents(/** @type {any} */ ([master]), '2026-10-31', '2026-10-31', null, { householdZone: 'Europe/Berlin' }));
  assert.deepEqual([shown.start_datetime, shown.end_datetime], ['2026-10-31T12:00', '2026-10-31']);
  const form = { allDay: false, start: '2026-10-31T12:00', end: '2026-10-31' };
  assert.equal(shiftSeriesEnd('2026-10-24T13:00', form, { ...form, start: '2026-10-31T13:00' }, master), '2026-10-24');
});

test('shiftSeriesEnd: an occurrence of another length does not change the series unless its length is edited (#3970)', () => {
  const master = { start_datetime: '2026-09-12T10:00', end_datetime: '2026-09-12T11:00', tzid: null };
  const shown = { allDay: false, start: '2026-09-19T10:00', end: '2026-09-19T12:00' };
  assert.equal(shiftSeriesEnd(master.start_datetime, shown, shown, master), '2026-09-12T11:00');
  assert.equal(shiftSeriesEnd(master.start_datetime, shown, { ...shown, end: '2026-09-19T12:30' }, master), '2026-09-12T12:30');
});

test('shiftSeriesEnd: saving only the title of a series that begins in such a night keeps its end (#3918)', async () => {
  const { setDisplayTimeZone } = await import('../public/shared/timezone.ts');
  setDisplayTimeZone('Europe/Berlin');
  try {
    for (const [first, last] of [['2026-10-24T23:00', '2026-10-25T07:00'], ['2026-03-28T23:00', '2026-03-29T07:00']]) {
      // Opened on an ordinary night, as a server in UTC shows it.
      const form = { allDay: false, start: '2026-11-14T23:00', end: '2026-11-15T07:00' };
      assert.equal(shiftSeriesEnd(first, form, form, { start_datetime: first, end_datetime: last }), last);
    }
    // 02:30 does not exist in this night, and an empty time sends the bare day: both still give an end.
    const form = { allDay: false, start: '2026-03-29T02:30', end: '2026-03-29T04:00' };
    assert.equal(shiftSeriesEnd('2026-03-29T02:30', null, form, { start_datetime: '2026-09-13T02:30', end_datetime: '2026-09-13T04:00' }), '2026-03-29T04:00');
    assert.equal(shiftSeriesEnd('2026-03-29T00:00', null, { allDay: false, start: '2026-04-05', end: '2026-04-05T04:00' }, { start_datetime: '2026-09-13T00:00', end_datetime: null }), '2026-03-29T04:00');
  } finally {
    setDisplayTimeZone(null);
  }
});

// --------------------------------------------------------
// Welche Serie lässt sich zerlegen? (#880)
//
// Die Trennung entscheidet den Löschumfang: eine lokale Serie bekommt die
// Scope-Auswahl, eine fremde wird immer ganz gelöscht - und muss das vorher
// sagen. Beide Funktionen sind hier zusammen geprüft, weil sie zusammen eine
// vollständige Fallunterscheidung ergeben sollen: was weder lokal noch extern
// wiederkehrend ist, ist ein Einzeltermin, und für den gilt keine der beiden.
// --------------------------------------------------------

const RULE = 'FREQ=WEEKLY';

test('isLocalRecurringSeries: eine rein lokale Serie', () => {
  assert.equal(isLocalRecurringSeries({
    recurrence_rule: RULE,
    external_source: 'local',
    is_local_recurring_series: true,
    can_override_occurrence: true,
  }), true);
});

test('isLocalRecurringSeries: linked child without its own rule uses server capability', () => {
  assert.equal(isLocalRecurringSeries({
    recurrence_rule: null,
    series_id: 41,
    recurrence_id: '2026-10-31',
    is_local_recurring_series: true,
    can_override_occurrence: true,
  }), true);
});

test('isLocalRecurringSeries: ein Einzeltermin ist keine Serie', () => {
  assert.equal(isLocalRecurringSeries({ external_source: 'local' }), false);
  assert.equal(isLocalRecurringSeries({ recurrence_rule: '', external_source: 'local' }), false);
});

test('isLocalRecurringSeries: jede fremde Quelle schließt aus', () => {
  for (const source of ['google', 'apple', 'caldav', 'ics', 'outlook']) {
    assert.equal(
      isLocalRecurringSeries({ recurrence_rule: RULE, external_source: source }),
      false,
      `external_source=${source} gilt fälschlich als lokal`,
    );
  }
});

test('isLocalRecurringSeries: ein Kalenderbezug schließt aus, auch bei source=local', () => {
  // Beide Achsen zählen einzeln - eine Zeile kann ihren Ursprung noch als
  // 'local' führen und trotzdem an einem fremden Kalender hängen.
  assert.equal(isLocalRecurringSeries({ recurrence_rule: RULE, external_source: 'local', calendar_ref_id: 7 }), false);
  assert.equal(isLocalRecurringSeries({ recurrence_rule: RULE, external_source: 'local', subscription_id: 3 }), false);
});

test('isLocalRecurringSeries: client does not override a negative server capability', () => {
  assert.equal(isLocalRecurringSeries({
    recurrence_rule: RULE,
    external_source: 'local',
    is_local_recurring_series: true,
    can_override_occurrence: false,
  }), true);
});

test('canOverrideCalendarOccurrence remains actor-specific for a non-owner local series', () => {
  const visibleNonOwnerSeries = {
    recurrence_rule: RULE,
    external_source: 'local',
    is_local_recurring_series: true,
    can_override_occurrence: false,
  };
  assert.equal(isLocalRecurringSeries(visibleNonOwnerSeries), true);
  assert.equal(isExternalRecurringSeries(visibleNonOwnerSeries), false);
  assert.equal(canOverrideCalendarOccurrence(visibleNonOwnerSeries), false);
});

test('a structurally local series without occurrence authority requires a whole-series confirmation', () => {
  const localNonOwnerSeries = {
    recurrence_rule: RULE,
    is_local_recurring_series: true,
    can_override_occurrence: false,
  };
  assert.equal(requiresWholeSeriesConfirmation(localNonOwnerSeries), true);
  assert.equal(requiresWholeSeriesConfirmation({
    ...localNonOwnerSeries,
    can_override_occurrence: true,
  }), false);
  assert.equal(requiresWholeSeriesConfirmation({
    recurrence_rule: RULE,
    is_local_recurring_series: false,
    can_override_occurrence: false,
  }), false);
});

test('isExternalRecurringSeries ist das Gegenstück, nicht die Verneinung', () => {
  // Der Unterschied ist der Einzeltermin: er ist nicht lokal-wiederkehrend,
  // aber auch nicht extern-wiederkehrend - er darf keine Rückfrage auslösen.
  const single   = { external_source: 'caldav', calendar_ref_id: 7 };
  const external = { recurrence_rule: RULE, external_source: 'caldav', calendar_ref_id: 7, can_override_occurrence: false };
  const local    = { recurrence_rule: RULE, external_source: 'local', is_local_recurring_series: true, can_override_occurrence: true };

  assert.equal(isExternalRecurringSeries(single),   false, 'Einzeltermin würde nachfragen');
  assert.equal(isExternalRecurringSeries(external), true,  'fremde Serie fragt nicht nach');
  assert.equal(isExternalRecurringSeries(local),    false, 'lokale Serie bekäme die Rückfrage statt der Auswahl');
});

test('Die beiden Fälle überschneiden sich nie', () => {
  const cases = [
    {},
    { recurrence_rule: RULE, can_override_occurrence: false },
    { recurrence_rule: RULE, external_source: 'google', can_override_occurrence: false },
    { recurrence_rule: RULE, external_source: 'local', calendar_ref_id: 1, can_override_occurrence: false },
    { recurrence_rule: RULE, external_source: 'local', subscription_id: 1, can_override_occurrence: false },
    { external_source: 'google', calendar_ref_id: 1 },
  ];
  for (const ev of cases) {
    assert.ok(
      !(isLocalRecurringSeries(ev) && isExternalRecurringSeries(ev)),
      `beide zugleich wahr für ${JSON.stringify(ev)}`,
    );
  }
});

test('Jede Serie fällt in genau einen der beiden Fälle', () => {
  // Sonst gäbe es eine Serie, die weder die Auswahl noch die Rückfrage bekommt
  // und damit wortlos ganz gelöscht würde - genau der Zustand aus #880.
  const series = [
    { recurrence_rule: RULE, external_source: 'local', can_override_occurrence: true },
    { recurrence_rule: RULE, external_source: 'caldav', calendar_ref_id: 4, can_override_occurrence: false },
    { recurrence_rule: RULE, subscription_id: 9, can_override_occurrence: false },
    { recurrence_rule: RULE, can_override_occurrence: false },
  ];
  for (const ev of series) {
    assert.ok(
      isLocalRecurringSeries(ev) !== isExternalRecurringSeries(ev),
      `keiner der beiden Fälle greift für ${JSON.stringify(ev)}`,
    );
  }
});

test('mutation targets use the server series and original slot for a moved linked child', () => {
  const moved = {
    id: 99,
    series_id: 41,
    recurrence_id: '2026-10-31',
    start_datetime: '2026-11-02T11:00',
    can_override_occurrence: true,
  };

  assert.deepEqual(recurrenceScope.calendarOccurrenceMutationTarget(moved, 'this'), {
    method: 'put',
    path: '/calendar/41/occurrences/2026-10-31',
    carriesReminderOffsets: true,
  });
  assert.deepEqual(recurrenceScope.calendarOccurrenceMutationTarget(moved, 'following'), {
    method: 'put',
    path: '/calendar/41/occurrences/2026-10-31/following',
    carriesReminderOffsets: true,
  });
  assert.deepEqual(recurrenceScope.calendarOccurrenceMutationTarget(moved, 'series'), {
    method: 'put',
    path: '/calendar/41',
    carriesReminderOffsets: false,
  });
  assert.deepEqual(recurrenceScope.calendarOccurrenceDeleteTarget(moved, 'this'), {
    method: 'delete',
    path: '/calendar/41/occurrences/2026-10-31',
  });
  assert.deepEqual(recurrenceScope.calendarOccurrenceDeleteTarget(moved, 'following'), {
    method: 'delete',
    path: '/calendar/41/occurrences/2026-10-31/following',
  });
});

test('only-this save sends one atomic request with offsets and no series-owned fields', async () => {
  const calls = [];
  const event = {
    id: 99,
    series_id: 41,
    recurrence_id: '2026-10-31',
    start_datetime: '2026-11-02T11:00',
  };
  const response = await recurrenceScope.requestCalendarOccurrenceMutation({
    api: {
      put: async (path, body) => {
        calls.push({ path, body });
        return { data: { id: 99 } };
      },
    },
    event,
    scope: 'this',
    body: {
      title: 'Moved appointment',
      recurrence_rule: 'FREQ=MONTHLY',
      target_google_calendar_id: 'provider-calendar',
    },
    reminderOffsets: [60, 1440],
    confirmCount: async () => true,
  });

  assert.deepEqual(calls, [{
    path: '/calendar/41/occurrences/2026-10-31',
    body: {
      title: 'Moved appointment',
      reminder_offsets: [60, 1440],
    },
  }]);
  assert.equal(response.data.id, 99);
});

test('following save keeps validated successor sync targets and reminder offsets', async () => {
  const calls = [];
  await recurrenceScope.requestCalendarOccurrenceMutation({
    api: { put: async (path, body) => { calls.push({ path, body }); return { data: { id: 42 } }; } },
    event: { series_id: 41, recurrence_id: '2026-10-31' },
    scope: 'following',
    body: {
      title: 'Synced successor',
      target_google_calendar_id: null,
      target_caldav_account_id: 7,
      target_caldav_calendar_url: 'https://dav.test/family/',
      target_outlook_account_id: null,
      target_outlook_calendar_id: null,
    },
    reminderOffsets: [15],
    confirmCount: async () => true,
  });

  assert.deepEqual(calls, [{
    path: '/calendar/41/occurrences/2026-10-31/following',
    body: {
      title: 'Synced successor',
      target_google_calendar_id: null,
      target_caldav_account_id: 7,
      target_caldav_calendar_url: 'https://dav.test/family/',
      target_outlook_account_id: null,
      target_outlook_calendar_id: null,
      reminder_offsets: [15],
    },
  }]);
});

test('recurring delete sends the selected server target and keepalive option', async () => {
  const calls = [];
  await recurrenceScope.requestCalendarOccurrenceDelete({
    api: { delete: async (path, options) => { calls.push({ path, options }); } },
    event: { series_id: 41, recurrence_id: '2026-10-31' },
    scope: 'this',
    keepalive: true,
  });
  assert.deepEqual(calls, [{
    path: '/calendar/41/occurrences/2026-10-31',
    options: { keepalive: true },
  }]);
});

test('orphan confirmation retries the exact count the user confirmed', async () => {
  const attempts = [];
  const confirmations = [];
  const result = await recurrenceScope.withCalendarOrphanConfirmation(
    async (confirmedCount) => {
      attempts.push(confirmedCount);
      if (attempts.length === 1) {
        const error = new Error('server prose must not be rendered');
        error.status = 409;
        error.data = {
          code: 409,
          conflict: 'calendar_override_orphans',
          orphaned_override_count: 2,
        };
        throw error;
      }
      return { data: { id: 41 } };
    },
    async (count) => { confirmations.push(count); return true; },
  );

  assert.deepEqual(attempts, [undefined, 2]);
  assert.deepEqual(confirmations, [2]);
  assert.equal(result.data.id, 41);
});

test('a stale orphan count requires a fresh confirmation before another retry', async () => {
  const attempts = [];
  const confirmations = [];
  const counts = [2, 3];
  const result = await recurrenceScope.withCalendarOrphanConfirmation(
    async (confirmedCount) => {
      attempts.push(confirmedCount);
      if (counts.length) {
        const error = new Error('server prose must not be rendered');
        error.status = 409;
        error.data = {
          code: 409,
          conflict: 'calendar_override_orphans',
          orphaned_override_count: counts.shift(),
        };
        throw error;
      }
      return { data: { id: 41 } };
    },
    async (count) => { confirmations.push(count); return true; },
  );

  assert.deepEqual(attempts, [undefined, 2, 3]);
  assert.deepEqual(confirmations, [2, 3]);
  assert.equal(result.data.id, 41);
});

test('orphan confirmation stops after three changing conflicts', async () => {
  let count = 0;
  await assert.rejects(
    recurrenceScope.withCalendarOrphanConfirmation(async () => {
      const error = new Error('conflict');
      error.status = 409;
      error.data = {
        conflict: 'calendar_override_orphans',
        orphaned_override_count: ++count,
      };
      throw error;
    }, async () => true),
    /changed too many times/,
  );
  assert.equal(count, 3);
});

// --------------------------------------------------------
// Der Löschpfad selbst (#880): welche Rückfrage `requestDeleteEvent` stellt
// und ob danach gelöscht wird, misst test:calendar-occurrence-scope am
// Aufrufer. Hier stehen nur die Texte, die er braucht.
// --------------------------------------------------------

test('Die Schlüssel beider Rückfragen stehen in allen Locales', () => {
  const dir = new URL('../public/locales/', import.meta.url);
  // Die Schlüssel werden im Code aus einem Präfix ZUSAMMENGESETZT
  // (`${prompt}Title`), tauchen also nirgends vollständig auf. Ein fehlender
  // fiele erst im Dialog auf - deshalb hier vollständig aufgeführt.
  const keys = ['External Series', 'Name Day Event', 'Birthday Event', 'Subscribed Series']
    .flatMap((n) => ['Title', 'Detail', 'Confirm']
      .map((part) => `delete${n.replace(/ /g, '')}${part}`));
  const locales = readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.replace(/\.json$/, ''));
  assert.equal(locales.length, getSupportedLocales().length);
  for (const loc of locales) {
    const cal = JSON.parse(readFileSync(new URL(`${loc}.json`, dir), 'utf-8')).calendar;
    for (const k of keys) {
      assert.ok(typeof cal?.[k] === 'string' && cal[k].trim(), `${loc}.json: calendar.${k} fehlt oder ist leer`);
    }
    for (const k of ['deleteExternalSeriesDetail', 'deleteNameDayEventDetail', 'deleteBirthdayEventDetail', 'deleteSubscribedSeriesDetail']) {
      assert.ok(cal[k].includes('{{title}}'), `${loc}.json: ${k} nennt den Termin nicht`);
    }
  }
  const cs = JSON.parse(readFileSync(new URL('cs.json', dir), 'utf-8')).calendar;
  assert.equal(cs.deleteNameDayEventTitle, 'Odstranit svátek?');
});

test('Gruende eines abgelehnten Vorkommens haben einen Satz in allen Locales (#2034, #1909)', () => {
  // Dass die Seite beide Gruende auf diese Schluessel abbildet, beim Speichern
  // und auf allen drei Loeschwegen, misst test:calendar-occurrence-scope.
  const dir = new URL('../public/locales/', import.meta.url);
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.json'))) {
    const cal = JSON.parse(readFileSync(new URL(file, dir), 'utf-8')).calendar;
    for (const key of ['occurrenceGoneError', 'occurrenceMalformedError']) {
      assert.ok(typeof cal?.[key] === 'string' && cal[key].trim(), `${file}: calendar.${key}`);
    }
  }
});

test('whole-series-only warnings are meaningful in every locale and use no dash punctuation', () => {
  const keys = [
    'wholeSeriesOnlyNotice',
    'editWholeSeriesOnlyTitle',
    'editWholeSeriesOnlyDetail',
    'editWholeSeriesOnlyConfirm',
    'deleteWholeSeriesOnlyTitle',
    'deleteWholeSeriesOnlyDetail',
    'deleteWholeSeriesOnlyConfirm',
  ];
  const dir = new URL('../public/locales/', import.meta.url);
  const locales = readdirSync(dir).filter((file) => file.endsWith('.json'));
  assert.equal(locales.length, getSupportedLocales().length);
  for (const file of locales) {
    const cal = JSON.parse(readFileSync(new URL(file, dir), 'utf-8')).calendar;
    for (const key of keys) {
      assert.ok(typeof cal?.[key] === 'string' && cal[key].trim().length >= 4,
        `${file}: calendar.${key} fehlt oder ist bedeutungslos`);
      assert.doesNotMatch(cal[key], /[\u2010-\u2015]/, `${file}: calendar.${key} contains dash punctuation`);
    }
    assert.ok(cal.editWholeSeriesOnlyDetail.includes('{{title}}'), `${file}: edit detail omits title`);
    assert.ok(cal.deleteWholeSeriesOnlyDetail.includes('{{title}}'), `${file}: delete detail omits title`);
  }

  const de = JSON.parse(readFileSync(new URL('de.json', dir), 'utf-8')).calendar;
  assert.equal(de.editWholeSeriesOnlyTitle, 'Ganze Serie bearbeiten?');
  assert.equal(de.deleteWholeSeriesOnlyTitle, 'Ganze Serie löschen?');
});

test('truncateRuleBefore behaelt "am letzten Tag des Monats" (#960)', async () => {
  // Der Schnitt baut die Regel aus ihren Teilen NEU. Was er dabei nicht kennt,
  // faellt weg - und der zurueckbleibende Teil der Serie lief danach auf dem
  // Tag seines Startdatums statt am Monatsende. Dieselbe stille Umschreibung,
  // die die Wortlaut-Regel aus #756 an anderer Stelle verhindert.
  assert.equal(truncateRuleBefore('FREQ=MONTHLY;BYMONTHDAY=-1', '2026-05-31'),
    'FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20260530');
  assert.equal(truncateRuleBefore('FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=-1;COUNT=9', '2026-05-31'),
    'FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=-1;UNTIL=20260530');

  // Nur bei MONTHLY, und nur `-1` - der Validator nimmt nichts anderes an.
  assert.equal(truncateRuleBefore('FREQ=YEARLY;BYMONTHDAY=-1', '2026-05-31'),
    'FREQ=YEARLY;UNTIL=20260530');
  assert.equal(truncateRuleBefore('FREQ=MONTHLY;BYMONTHDAY=15', '2026-05-31'),
    'FREQ=MONTHLY;UNTIL=20260530');

  // Und das Ergebnis muss der Server annehmen, sonst scheitert das Speichern
  // des zurueckbleibenden Teils.
  const { RRULE_RE } = await import('../server/api/formats.ts');
  assert.ok(RRULE_RE.test(truncateRuleBefore('FREQ=MONTHLY;BYMONTHDAY=-1', '2026-05-31')));
});

test('followingMeansWholeSeries: der Anfang ist kein Schnitt', () => {
  // Der Master selbst (kein expandiertes Vorkommen).
  assert.equal(followingMeansWholeSeries({ is_recurring_instance: 0 }), true);
  // Eine spaetere Instanz: hier wird wirklich geschnitten.
  assert.equal(followingMeansWholeSeries({ is_recurring_instance: 1, is_series_start: 0 }), false);
  // DER FALL, UM DEN ES GEHT: erstes Vorkommen, das vom gespeicherten Datum
  // abweicht - abweichend UND trotzdem der Anfang.
  assert.equal(followingMeansWholeSeries({ is_recurring_instance: 1, is_series_start: 1 }), true);
  // Ohne das Feld (aeltere Antwort) bleibt es beim vorherigen Verhalten.
  assert.equal(followingMeansWholeSeries({ is_recurring_instance: 1 }), false);
});

test('Die Expansion markiert das erste Vorkommen, auch wenn es vom Start abweicht', () => {
  const base = {
    id: 1, title: 'Monatsletzter', all_day: 0,
    start_datetime: '2026-01-15T09:00', end_datetime: '2026-01-15T09:15',
    recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1',
  };
  const inst = expandRecurringEvents([base], '2026-01-01', '2026-04-30');
  const tage = inst.map((e) => e.start_datetime.slice(0, 10));
  assert.deepEqual(tage, ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
  // Der 31. Januar weicht vom gespeicherten 15. ab UND ist der Serienanfang.
  assert.equal(inst[0].is_recurring_instance, 1, 'weicht vom gespeicherten Datum ab');
  assert.equal(inst[0].is_series_start, 1, 'und ist trotzdem das erste Vorkommen');
  assert.equal(inst[1].is_series_start, 0, 'der zweite ist es nicht');
});

test('Ein Schnitt am ersten Vorkommen wuerde die Serie leeren - deshalb die Regel', () => {
  // DER BELEG FUER DIE REGEL, NICHT NUR IHRE WIEDERHOLUNG. Wer am ersten
  // Vorkommen \"diesen und alle folgenden\" waehlt und trotzdem kuerzt, baut ein
  // UNTIL vor den Anfang: eine Serie ohne jedes Vorkommen. Der Server lehnt
  // sie ab, und der erste sichtbare Termin liesse sich weder loeschen noch
  // bearbeiten.
  const base = {
    id: 1, title: 'Monatsletzter', all_day: 0,
    start_datetime: '2026-01-15T09:00', end_datetime: '2026-01-15T09:15',
    recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1',
  };
  const erste = expandRecurringEvents([base], '2026-01-01', '2026-04-30')[0];
  assert.equal(followingMeansWholeSeries(erste), true, 'die Regel greift hier');

  const gekuerzt = truncateRuleBefore(base.recurrence_rule, erste.start_datetime.slice(0, 10));
  const uebrig = expandRecurringEvents(
    [{ ...base, recurrence_rule: gekuerzt }], '2026-01-01', '2027-12-31'
  );
  assert.equal(uebrig.length, 0, `der Schnitt liesse nichts stehen: ${gekuerzt}`);
});

// --- #2876: am n-ten Wochentag behaelt die Serie ihre Monate ------------------

test('shiftSeriesStart: monatlich am n-ten Wochentag bleibt der Master in seinem Monat (#2876)', () => {
  // Alle 2 Monate ab Januar. Die Maerz-Instanz (3. Sonntag) wird auf den letzten
  // Dienstag im Maerz gezogen: +16 Tage schoeben den Master in den Februar, und
  // die Serie liefe Feb, Apr, Jun - ohne den eben bearbeiteten Termin.
  const rule = 'FREQ=MONTHLY;INTERVAL=2;BYDAY=-1TU';
  // Nur der Tag: die Uhrzeit folgt dem Versatz wie bei jeder Serie.
  assert.equal(shiftSeriesStart('2026-01-18T09:00', '2026-03-15T09:00', '2026-03-31T09:00', false, rule).slice(0, 10), '2026-01-27');
  assert.equal(shiftSeriesStart('2026-01-18', '2026-03-15', '2026-03-31', true, rule), '2026-01-27');
});

test('shiftSeriesStart: eine in den Nachbarmonat gezogene Instanz nimmt die Serie mit (#2876)', () => {
  assert.equal(shiftSeriesStart('2026-01-18', '2026-03-15', '2026-04-05', true, 'FREQ=MONTHLY;BYDAY=1SU'), '2026-02-01');
});

test('shiftSeriesStart: ohne Datumswechsel oder ohne Wochentagsregel bleibt es beim Versatz (#2876)', () => {
  assert.equal(shiftSeriesStart('2026-01-05', '2026-03-15', '2026-03-15', true, 'FREQ=MONTHLY;BYDAY=3SU'), '2026-01-05');
  assert.equal(shiftSeriesStart('2026-01-18', '2026-03-15', '2026-03-31', true, 'FREQ=MONTHLY'), '2026-02-03');
});

test('shiftSeriesStart: a start beside the rule adds no earlier occurrence when the series moves (#2876)', () => {
  // Start 20 January, "third Sunday": the first occurrence is 15 February. Dragging that one to the
  // 22nd must start the series there, not on 25 January, a day the series never had.
  const old = 'FREQ=MONTHLY;BYDAY=3SU';
  assert.equal(shiftSeriesStart('2026-01-20', '2026-02-15', '2026-02-22', true, 'FREQ=MONTHLY;BYDAY=4SU', old), '2026-02-22');
  // Every 2 months: January has none left, so the months are March, May.
  assert.equal(shiftSeriesStart('2026-01-20', '2026-05-17', '2026-05-24', true, 'FREQ=MONTHLY;INTERVAL=2;BYDAY=4SU', `${old};INTERVAL=2`), '2026-03-22');
  // The start is itself an occurrence: nothing changes.
  assert.equal(shiftSeriesStart('2026-01-18', '2026-02-15', '2026-02-22', true, 'FREQ=MONTHLY;BYDAY=4SU', old), '2026-01-25');
});

test('shiftSeriesStart: another weekday without another date adds no earlier occurrence (#2876)', () => {
  const old = 'FREQ=MONTHLY;BYDAY=3SU';
  // Start 20 January beside the rule, first occurrence 15 February: "fourth" goes on from there, not on 25 January.
  assert.equal(shiftSeriesStart('2026-01-20', '2026-02-15', '2026-02-15', true, 'FREQ=MONTHLY;BYDAY=4SU', old), '2026-02-15');
  assert.equal(shiftSeriesStart('2026-01-20T09:00', '2026-02-15T09:00', '2026-02-15T10:30', false, 'FREQ=MONTHLY;BYDAY=4SU', old), '2026-02-15T10:30');
  // Every 2 months counts from the first occurrence too, not from a month that had none.
  assert.equal(shiftSeriesStart('2026-01-20', '2026-02-15', '2026-02-15', true, `${old};INTERVAL=2`, old), '2026-02-15');
  // The same choice (title or time changed), or a start on the rule: the series stays where it is.
  assert.equal(shiftSeriesStart('2026-01-20', '2026-02-15', '2026-02-15', true, `${old};COUNT=5`, old), '2026-01-20');
  assert.equal(shiftSeriesStart('2026-01-18', '2026-02-15', '2026-02-15', true, 'FREQ=MONTHLY;BYDAY=4SU', old), '2026-01-18');
});

test('shiftSeriesStart: a weekly or daily series that becomes monthly does not start weeks earlier (#2876)', () => {
  // Weekly from 28 January, 4 February dragged to the 3rd: one day earlier, not 6 January.
  for (const old of ['FREQ=WEEKLY', 'FREQ=DAILY', 'FREQ=WEEKLY;BYDAY=WE']) {
    assert.equal(shiftSeriesStart('2026-01-28', '2026-02-04', '2026-02-03', true, 'FREQ=MONTHLY;BYDAY=1TU', old), '2026-01-27', old);
  }
  // From another monthly rule the month counts as before.
  assert.equal(shiftSeriesStart('2026-01-18', '2026-03-18', '2026-03-31', true, 'FREQ=MONTHLY;BYDAY=-1TU', 'FREQ=MONTHLY'), '2026-01-27');
});

/** Browser zone and household zone apart, both set back afterwards. */
function inZones(/** @type {string} */ browser, /** @type {string | null} */ household, /** @type {() => void} */ fn) {
  const before = process.env.TZ;
  process.env.TZ = browser;
  setDisplayTimeZone(household);
  try { fn(); } finally {
    setDisplayTimeZone(null);
    if (before === undefined) delete process.env.TZ; else process.env.TZ = before;
  }
}

test('shiftSeriesStart: an instant and the wall time of the form are read in one zone (#2876)', () => {
  const rule = 'FREQ=MONTHLY;BYDAY=1SU';
  // First Sunday 00:30 in Berlin, stored as instants. Only the title changes; the browser stands elsewhere.
  for (const browser of ['UTC', 'America/New_York', 'Europe/Berlin']) {
    inZones(browser, 'Europe/Berlin', () => {
      assert.equal(shiftSeriesStart('2026-01-31T23:30:00Z', '2026-02-28T23:30:00Z', '2026-03-01T00:30', false, rule, rule, 'Europe/Berlin'), '2026-02-01T00:30', browser);
      // Across the change to summer time the clock of the series stays.
      assert.equal(shiftSeriesStart('2026-01-31T23:30:00Z', '2026-05-02T22:30:00Z', '2026-05-03T00:30', false, rule, rule, 'Europe/Berlin'), '2026-02-01T00:30', browser);
    });
  }
});

test('shiftSeriesStart: the weekday of the rule counts in the zone of the series (#2876)', () => {
  const [third, fourth] = ['FREQ=MONTHLY;BYDAY=3SU', 'FREQ=MONTHLY;BYDAY=4SU'];
  for (const browser of ['UTC', 'Europe/Berlin']) {
    inZones(browser, 'Europe/Berlin', () => {
      // Sunday 23:30 in New York is Monday 05:30 in Berlin. The March one moves a week on: the series
      // starts on the fourth Sunday of January in New York, which Berlin shows as Monday the 26th.
      assert.equal(shiftSeriesStart('2026-01-19T04:30:00Z', '2026-03-16T03:30:00Z', '2026-03-23T04:30', false, fourth, third, 'America/New_York').slice(0, 10), '2026-01-26', browser);
      // Another weekday without another date: the start is an occurrence in New York, nothing moves.
      assert.equal(shiftSeriesStart('2026-01-19T04:30:00Z', '2026-02-16T04:30:00Z', '2026-02-16T05:30', false, fourth, third, 'America/New_York'), '2026-01-19T05:30', browser);
    });
  }
});

test('shiftSeriesStart: INTERVAL counts also right behind the RRULE: prefix (#2876)', () => {
  const old = 'RRULE:INTERVAL=2;FREQ=MONTHLY;BYDAY=3SU';
  assert.equal(shiftSeriesStart('2026-01-20', '2026-05-17', '2026-05-24', true, 'FREQ=MONTHLY;INTERVAL=2;BYDAY=4SU', old), '2026-03-22');
});

test('shiftSeriesStart: a series in another zone is moved on its own clock (#2876)', () => {
  // Third Sunday 18:30 in New York, 23:30 in Berlin while New York alone is on summer time. The March
  // one goes to 29 March 23:30, the first day of summer time in Berlin: 17:30 in New York from then on.
  const [third, last] = ['FREQ=MONTHLY;BYDAY=3SU', 'FREQ=MONTHLY;BYDAY=-1SU'];
  for (const browser of ['UTC', 'Europe/Berlin']) {
    inZones(browser, 'Europe/Berlin', () => {
      assert.equal(shiftSeriesStart('2026-01-18T23:30:00Z', '2026-03-15T22:30:00Z', '2026-03-29T23:30', false, last, third, 'America/New_York'), '2026-01-25T23:30', browser);
      // Only the title changes, on the day the two clocks are five hours apart.
      assert.equal(shiftSeriesStart('2026-01-18T23:30:00Z', '2026-03-15T22:30:00Z', '2026-03-15T23:30', false, third, third, 'America/New_York'), '2026-01-19T00:30', browser);
    });
  }
});

test('shiftSeriesStart: moved across the clock change, the time of day stays (#3889)', () => {
  inZones('Europe/Berlin', null, () => {
    assert.equal(shiftSeriesStart('2026-09-06T09:00', '2026-10-18T09:00', '2026-10-25T09:00', false, 'FREQ=WEEKLY', 'FREQ=WEEKLY'), '2026-09-13T09:00');
    // The start of the series itself moves across the change.
    assert.equal(shiftSeriesStart('2026-10-18T09:00', '2026-11-01T09:00', '2026-11-08T09:00', false, 'FREQ=WEEKLY', 'FREQ=WEEKLY'), '2026-10-25T09:00');
    assert.equal(shiftSeriesStart('2026-03-22T09:00', '2026-04-05T09:00', '2026-04-12T10:15', false, 'FREQ=WEEKLY', 'FREQ=WEEKLY'), '2026-03-29T10:15');
  });
});

test('truncateRuleBefore: a weekday written with BYSETPOS keeps its week (#2876)', () => {
  for (const [rule, byday] of [['FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3', '3SU'], ['RRULE:BYSETPOS=-1;FREQ=MONTHLY;INTERVAL=2;BYDAY=FR', '-1FR']]) {
    assert.match(truncateRuleBefore(rule, '2026-07-19') ?? '', new RegExp(`BYDAY=${byday};UNTIL=20260718$`), rule);
  }
  const series = { id: 1, start_datetime: '2026-01-18', end_datetime: null, all_day: 1 };
  const days = (/** @type {string} */ rule) => expandRecurringEvents([{ ...series, recurrence_rule: rule }], '2026-01-01', '2026-12-31')
    .map((/** @type {any} */ e) => e.start_datetime.slice(0, 10));
  const whole = 'FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3';
  const before = days(whole).filter((/** @type {string} */ day) => day < '2026-07-19');
  assert.equal(before.length, 6);
  assert.deepEqual(days(truncateRuleBefore(whole, '2026-07-19') ?? ''), before);
});
