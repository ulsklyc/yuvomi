/**
 * Modul: Schichtplan - Eintraege aus Plaenen in den Ansichten.
 * Zweck: was die Leser mit `source: 'plan'` tun: ein Schultag liest sich als ein Wort mit Spanne, ausgefallene
 *        Stunden zaehlen nirgends als laufend oder als belegte Zeit, die Statistik rechnet nur Arbeitszeit, der
 *        Monats-Editor uebergeht Stunden, der Kalender zeichnet Ausgefallenes nicht, das Tagesblatt schreibt nie
 *        still ueber einen Stundenplan.
 * Ausfuehren: npm run test:schedule-plan-views
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withSchedule, shiftTypeRow } from './schedule-harness.js';

const model = await import('../public/pages/schedule/model.ts');
const shared = await import('../public/pages/schedule/shared.ts');
const parts = await import('../public/pages/schedule/parts.ts');
const editor = await import('../public/pages/schedule/month-editor-state.ts');
const today = await import('../public/utils/schedule-today.ts');
const calendar = await import('../public/pages/calendar/data.ts');
const daySheet = await import('../public/pages/schedule/day-sheet.ts');

const DATE = '2027-01-11';
const lesson = (/** @type {number} */ id, /** @type {string} */ name, /** @type {string} */ start_time, /** @type {string} */ end_time, over = {}) => ({
  date_key: DATE, user_id: 2, source: 'plan', plan_id: 4, plan_item_id: id, shift_type_id: null, is_free: false,
  counts_as_work: false, cancelled: false, change: null, note: null,
  plan: { name: 'Class 7b', category: 'school', kind: 'timetable' },
  lesson: { subject_id: id, title: name, label: null, room: 'B12', teacher: 'Weber', period: id, week_index: null },
  shift_type: { id: null, name, short_code: name.slice(0, 2), color: '#2563EB', start_time, end_time, fields: [] },
  field_values: {}, ...over,
});
const school = [
  lesson(1, 'Mathematics', '08:00', '08:45'),
  lesson(2, 'English', '08:50', '09:35'),
  lesson(3, 'Sport', '09:55', '10:40', { cancelled: true }),
];
const swim = lesson(9, 'Swimming', '15:00', '16:30', { plan_id: 5, plan: { name: 'Swim club', category: 'club', kind: 'times' }, lesson: { room: null, teacher: null } });
const dayOf = (/** @type {any[]} */ entries, /** @type {any} */ nowMinutes = null) => model.personDay(model.indexEntries(entries), DATE, 2, { nowMinutes });

test('a school day reads as its word and span, the club beside it as its own entry', async () => {
  await withSchedule({}, () => {
    const info = parts.daySummary(dayOf([swim, ...school]));
    assert.equal(info.word, 'schedule.plans.category.school');
    assert.equal(info.time, today.compactSpanText(school.slice(0, 2)), 'the cancelled last lesson ends nothing');
    assert.equal(info.lines?.length, 3, 'all lessons are lines, the cancelled one too');
    assert.deepEqual(info.more.map((entry) => entry.shift_type.name), ['Swimming']);
  });
});

test('a cancelled lesson is never now or next, blocks no time and reaches into no day', () => {
  const day = dayOf(school, 10 * 60);
  assert.deepEqual(day.rows.map((row) => row.state), ['past', 'past', 'cancelled']);
  assert.equal(today.personNow(day.rows).kind, 'done');
  assert.equal(today.personNow(dayOf([school[2]], 9 * 60).rows).kind, 'free');
  assert.deepEqual(model.daySpans(day), [[480, 525], [530, 575]]);
  assert.deepEqual(today.continuesInto([lesson(4, 'Night', '22:00', '06:00', { cancelled: true })]), []);
});

test('statistics count only working time: school none, office one shift a day, absences nothing', () => {
  const office = (/** @type {number} */ id, /** @type {string} */ from, /** @type {string} */ to, over = {}) => lesson(id, 'Office', from, to, { plan_id: 6, counts_as_work: true, ...over });
  const pupil = shared.tally(school);
  assert.deepEqual([pupil.minutes, pupil.shifts, pupil.freeDays, pupil.perType.length], [0, 0, 0, 0]);
  const worker = shared.tally([office(1, '08:00', '12:00'), office(2, '13:00', '17:00'), office(3, '18:00', '19:00', { cancelled: true })]);
  assert.deepEqual([worker.minutes, worker.shifts], [480, 1]);
  const holiday = shiftTypeRow({ id: 8, name: 'Holiday', start_time: '10:00', end_time: '14:00' });
  const half = shared.tally([{ date_key: DATE, source: 'extra', absence: true, shift_type: holiday }]);
  assert.deepEqual([half.minutes, half.shifts, half.otherDays], [0, 0, 1]);
});

test('the month editor takes lessons for no value of the day', () => {
  assert.equal(editor.buildBaseline(school, [DATE]).get(DATE)?.value, null);
  assert.equal(editor.buildBaseline(school, [DATE]).get(DATE)?.rows, 0);
});

test('the calendar draws no cancelled lesson of its own: a school day keeps it for its detail, outside one it is gone', () => {
  const [day, ...rest] = calendar.scheduleForRange({ entries: /** @type {any[]} */ (school) }, DATE).entries;
  assert.equal(rest.length, 0, 'one entry for the day');
  assert.deepEqual(day.lessons?.map((entry) => [entry.plan_item_id, Boolean(entry.cancelled)]), [[1, false], [2, false], [3, true]]);
  assert.equal(day.shift_type?.end_time, school[1].shift_type?.end_time, 'the span ends with the last lesson that takes place');
  assert.deepEqual(calendar.scheduleForRange({ entries: /** @type {any[]} */ ([{ ...swim, cancelled: true }]) }, DATE).entries, []);
});

test('the day sheet of a lesson day offers no note of its own and names the plan', async () => {
  await withSchedule({ types: [shiftTypeRow()] }, () => {
    const html = daySheet.__test.daySheetHtml(daySheet.__test.newDayDraft(1, DATE, [{ ...school[0], user_id: 1 }]));
    assert.doesNotMatch(html, /data-form="note"/, 'a note here would write a free day over the lessons');
    assert.match(html, /schedule\.plans\.originPlan/);
    assert.match(html, /B12/);
  });
});

test('in Day the entry that runs now leads the row, not the school or lecture that starts later', async () => {
  const lecture = lesson(1, 'Statistics', '10:15', '11:45', { plan_id: 8, plan: { name: 'Uni', category: 'university', kind: 'times' } });
  const office = lesson(2, 'Office', '08:00', '16:30', { plan_id: 9, counts_as_work: true, plan: { name: 'Office', category: 'work', kind: 'times' } });
  const view = await import('../public/pages/schedule/view-day.ts');
  await withSchedule({}, () => {
    const html = view.personRowHtml(dayOf([lecture, office], 10 * 60 + 10), { now: 10 * 60 + 10 });
    assert.match(html, /sv-row__title">Office</, 'what runs heads the row');
  });
});

test('a narrow box says what kind of plan it is, never "Plan" or a letter', async () => {
  await withSchedule({}, () => {
    assert.equal(parts.daySummary(dayOf([swim])).short.replace(/\u00AD/g, ''), 'schedule.plans.categoryShort.club');
    assert.equal(parts.shortWord(/** @type {any} */ ({ source: 'pattern', shift_type: { name: 'Stundenplan 7b', short_code: '' } })), 'Stundenplan');
  });
});

const week = await import('../public/pages/schedule/view-week.ts');

test('changes are said in words: the week cell counts the block it names, the spoken name says what changed', async () => {
  await withSchedule({}, () => {
    const moved = lesson(1, 'Mathematics', '08:00', '08:45', { change: { room: 'C3', subject_id: null, title: null, start_time: null }, original: { room: 'B12' }, lesson: { subject_id: 1, title: 'Mathematics', label: null, room: 'C3', teacher: null, period: 1, week_index: null }, note: 'class test' });
    const gone = { ...swim, cancelled: true };
    const day = dayOf([moved, school[1], school[2], gone]);
    assert.deepEqual(parts.daySummary(day).changes, { cancelled: 1, changed: 1 }, 'the club date stands on its own line');
    const cell = week.weekCellHtml(day, { wide: true });
    assert.match(cell, /class="sv-cell__change">schedule\.plans\.cancelledCount/);
    assert.match(cell, /class="sv-cell__change">schedule\.lesson\.changedCount/);
    assert.match(cell, /class="sv-cell__more [^"]*is-cancelled"/, 'the cancelled club date is struck through');
    assert.match(parts.dayText(day), /Mathematics [^,]*\(schedule\.lesson\.newRoom, C3\), class test/);
    assert.match(parts.dayText(day), /Sport[^,]*\(schedule\.plans\.cancelled\)/);
    const off = week.weekCellHtml(dayOf(school.map((entry) => ({ ...entry, cancelled: true }))), { wide: true });
    assert.match(off, /sv-cell [^"]*is-cancelled/);
    assert.match(off, /schedule\.lesson\.allCancelled/);
  });
});

// ------------------------------------------------------------------ the day sheet's tiles

const timed = (/** @type {number} */ id, /** @type {string} */ name, /** @type {string} */ start_time) => shiftTypeRow({ id, name, short_code: name.slice(0, 2), start_time, end_time: '23:00' });
const oldLessons = { id: 1, user_id: 2, name: 'Old timetable', cycle_length: 7, is_active: 0, days: [{ position: 0, shift_type_id: 3 }] };

test('a lesson type of a former timetable has no tile: it stands behind "more shift types", by name', async () => {
  await withSchedule({}, () => {
    const state = shared.state;
    const saved = { types: state.types, patterns: state.patterns, overrides: state.overrides, extras: state.extras };
    try {
      Object.assign(state, { types: [timed(3, '1st period', '08:00'), timed(4, 'Early', '06:00')], patterns: [oldLessons], overrides: [], extras: [] });
      const draft = daySheet.newDayDraft(2, DATE);
      const html = daySheet.daySheetHtml(draft);
      assert.deepEqual([...html.matchAll(/data-panel="change" data-type-id="(\d*)"/g)].map((m) => m[1]), ['4', '']);
      assert.match(html, /data-panel="all-types"><span>schedule\.views\.moreTypes<\/span><span class="day-sheet__row-hint"><span class="day-sheet__row-text"></);
      assert.doesNotMatch(html, /1st period/, 'the row names no type of a switched-off plan');
      draft.allTypes = true;
      assert.deepEqual([...daySheet.daySheetHtml(draft).matchAll(/data-panel="change" data-type-id="(\d*)"/g)].map((m) => m[1]), ['4', '3', ''], 'nothing is gone');
      assert.match(html, /<div class="day-sheet__head"><div class="day-sheet__who">[\s\S]*<div class="day-sheet__date">[\s\S]*<\/div><\/div>/, 'who and which day in one row');
      assert.doesNotMatch(html, /day-sheet__type-name[^>]*data-short/, 'a tile never shrinks to the short code');
      assert.deepEqual(daySheet.quickTypes(2).map((type) => type.id), [4]);
    } finally {
      Object.assign(state, saved);
    }
  });
});

test('the sheet of a single lesson is titled with its subject', async () => {
  await withSchedule({}, () => {
    const draft = daySheet.newDayDraft(2, DATE, school);
    const panel = daySheet.__test.dayPanel(draft);
    assert.match(panel.title, /^schedule\.views\.day/);
    draft.lesson = 2;
    assert.equal(panel.title, 'English');
  });
});
