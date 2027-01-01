// Das Tagesblatt und was Tag, Woche und Monat je Tag zeigen: Rotation / Ausnahme / frei,
// 24-h- und Nacht-Fortsetzung, die Schichtkacheln samt Rueckgaengig, "Zurueck zur
// Rotation".
// Modell und Markup sind reine Funktionen; geschrieben wird gegen einen Stub von /api.js.
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import { scheduleSource } from './schedule-source.js';
import { shiftDateKey } from '../server/utils/timezone.js';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./test-browser-loader.mjs', import.meta.url);

const { __test: shell } = await import('../public/pages/schedule/index.ts');
const sheet = await import('../public/pages/schedule/day-sheet.ts');
const model = await import('../public/pages/schedule/model.ts');
const viewState = await import('../public/pages/schedule/view-state.ts');
const { weekCellHtml } = await import('../public/pages/schedule/view-week.ts');
const { monthCellHtml } = await import('../public/pages/schedule/view-month.ts');
const { personRowHtml } = await import('../public/pages/schedule/view-day.ts');
const { todayKey } = await import('../public/shared/date.ts');
const { shiftMonth } = await import('../public/pages/schedule/month-editor-state.ts');
const { rotationTypeIdsOn } = await import('../public/pages/schedule/rotation.ts');

const EARLY = { id: 1, name: 'Early', short_code: 'E', color: '#0891b2', start_time: '06:00', end_time: '14:00', fields: [] };
const LATE = { id: 2, name: 'Late', short_code: 'L', color: '#c026d3', start_time: '14:00', end_time: '00:00', fields: [] };
const NIGHT = { id: 3, name: 'Night', short_code: 'N', color: '#2563eb', start_time: '22:00', end_time: '06:00', fields: [{ id: 7, name: 'Ward' }, { id: 8, name: 'Room' }] };
const DUTY = { id: 4, name: '24-h duty', short_code: '24', color: '#b45309', start_time: '08:00', end_time: '08:00', fields: [] };
const VACATION = { id: 5, name: 'Vacation', short_code: 'V', color: '#64748b', start_time: null, end_time: null, fields: [] };
const TYPES = [EARLY, LATE, NIGHT, DUTY, VACATION];

const entry = (/** @type {any} */ date_key, /** @type {any} */ type, source = 'override', extra = {}) => ({ user_id: 1, date_key, source, shift_type: type, shift_type_id: type?.id ?? null, is_free: !type, note: null, field_values: {}, ...extra });

function setUp(/** @type {any} */ { patterns = [], overrides = [], extras = [], me = 1, admin = false } = {}) {
  shell.setOwnerContext({ users: [{ id: 1, display_name: 'Alex' }, { id: 2, display_name: 'Mia' }], people: [{ id: 1, display_name: 'Alex' }, { id: 2, display_name: 'Mia' }], patterns, overrides, extras, me, mayManageOthers: admin });
  Object.assign(shell.scheduleState(), { types: TYPES, weekStartPref: 'monday' });
}

const plain = (/** @type {any} */ html) => html.replaceAll('&quot;', '"');
/** Ein Tag der Person 1, wie jede Ansicht ihn liest. */
const dayOf = (/** @type {string} */ key, /** @type {any[]} */ entries, /** @type {number | null} */ nowMinutes = null) => model.personDay(model.indexEntries(entries), key, 1, { nowMinutes });
const weekCell = (/** @type {string} */ key, /** @type {any[]} */ entries, opts = {}) => plain(weekCellHtml(dayOf(key, entries), opts));
/** Eine Zelle des Monats mit einer Person; der gewaehlte Tag ist der 1. November 2026. */
const monthCell = (/** @type {string} */ key, /** @type {any[]} */ entries) => {
  Object.assign(viewState.ui, { date: '2026-11-01', index: model.indexEntries(entries), holidays: [] });
  return plain(monthCellHtml(key, [1]));
};

test('the month grid is full weeks in the household week start', () => {
  setUp();
  const monday = viewState.monthGridOf('2026-11-15');
  assert.equal(monday[0], '2026-10-26');
  assert.equal(monday.at(-1), '2026-12-06');
  assert.equal(monday.length % 7, 0);
  shell.scheduleState().weekStartPref = 'sunday';
  const sunday = viewState.monthGridOf('2026-11-15');
  assert.equal(sunday[0], '2026-11-01');
  assert.equal(sunday.at(-1), '2026-12-05', 'Nov 30 is a Monday: the last Sunday-start week runs to Saturday Dec 5');
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
});

test('a rotation day is the receded plan variant, an override is solid, a free override is the free unit', () => {
  setUp();
  const rotation = [entry('2026-11-03', EARLY, 'pattern', { pattern_id: 9 })];
  assert.match(weekCell('2026-11-03', rotation), /class="sv-cell sv-shift sv-shift--plan"/);
  assert.match(monthCell('2026-11-03', rotation), /sv-shift sv-shift--plan/);
  const changed = [entry('2026-11-04', LATE)];
  assert.match(weekCell('2026-11-04', changed), /class="sv-cell sv-shift"/);
  assert.doesNotMatch(monthCell('2026-11-04', changed), /sv-shift--plan/);
  for (const source of ['override', 'pattern']) {
    const off = [entry('2026-11-05', null, source)];
    assert.match(weekCell('2026-11-05', off), /class="sv-cell sv-cell--free"[^>]*>[^]*schedule\.views\.free/, source);
    assert.doesNotMatch(monthCell('2026-11-05', off), /sv-shift/, source);
  }
});

// Das Fach steht am Tag und im Screenreader-Namen.
test('a timetable subject stands in the day row, the wide week cell and the spoken name of a day', () => {
  setUp();
  const subject = { id: 6, name: '1. Stunde', short_code: '1', color: '#0e7490', start_time: '08:00', end_time: '08:45', fields: [{ id: 11, name: 'Fach', position: 0, show_in_overlay: 1 }] };
  const lesson = [entry('2026-11-04', subject, 'pattern', { field_values: { 11: 'Mathe' } })];
  assert.match(plain(personRowHtml(dayOf('2026-11-04', lesson))), /sv-row__sub">[^<]*Mathe/, 'the row of the day shows the subject');
  assert.match(weekCell('2026-11-04', lesson, { wide: true }), /sv-cell__meta">[^<]*Mathe/, 'the wide week cell shows it');
  assert.match(weekCell('2026-11-04', lesson), /aria-label="[^"]*1\. Stunde, Mathe/, 'the screen reader hears it');
  assert.match(monthCell('2026-11-04', lesson), /aria-label="[^"]*1\. Stunde, Mathe/);
  assert.doesNotMatch(weekCell('2026-11-05', [entry('2026-11-05', subject, 'pattern')], { wide: true }), /sv-cell__meta/, 'no value, no line');
});

test('the day sheet: a type with fields offers them beside the note, a multi-entry day hides note and fields', () => {
  setUp();
  const sheetFor = (/** @type {any} */ entries, key = '2026-11-04') => sheet.daySheetHtml(sheet.newDayDraft(1, key, entries));
  const withFields = sheetFor([entry('2026-11-04', NIGHT, 'override')]);
  assert.match(withFields, /data-form="note"/);
  assert.match(withFields, /day-sheet__label">Ward<\/h3>[^]*data-panel="field-other" data-field="7"/, 'the attached field is there without a value');
  assert.match(withFields, /day-sheet__label">Room<\/h3>[^]*data-panel="field-other" data-field="8"/);
  const without = sheetFor([entry('2026-11-04', EARLY, 'override')]);
  assert.match(without, /data-form="note"/);
  assert.doesNotMatch(without, /data-panel="field|class="day-sheet__tag[ "]/, 'a type without fields: no chips, no tags');
  const filled = sheetFor([entry('2026-11-04', NIGHT, 'override', { field_values: { 7: 'ICU' } })]);
  assert.match(filled, /day-sheet__tag">Ward: ICU</, 'a value shows on the card');
  assert.match(filled, /data-panel="field" data-field="7" data-value="ICU" aria-pressed="true"/, 'and as the chosen chip');
  const several = sheetFor([entry('2026-11-04', NIGHT, 'override'), entry('2026-11-04', EARLY, 'override')]);
  assert.doesNotMatch(several, /data-form="note"|data-panel="field/, 'a multi-entry day hides note and fields');
});

test('the day list: the running lesson, subject and room per line, an extra on its own line, a continuation says until', () => {
  setUp();
  const subject = (/** @type {any} */ id, /** @type {any} */ start_time, /** @type {any} */ end_time) => ({ id, name: `${id}. Stunde`, short_code: String(id), color: '#0e7490', start_time, end_time, fields: [{ id: 11, name: 'Fach', position: 0, show_in_overlay: 1 }, { id: 12, name: 'Raum', position: 1, show_in_overlay: 1 }] });
  const lesson = (/** @type {any} */ id, /** @type {any} */ start, /** @type {any} */ end, /** @type {any} */ fach, /** @type {any} */ raum) => entry('2026-11-25', subject(id, start, end), 'pattern', { field_values: { 11: fach, 12: raum } });
  const entries = [
    lesson(1, '08:00', '08:45', 'Mathe', 'R12'), lesson(2, '09:55', '10:40', 'Englisch', 'R7'),
    entry('2026-11-25', LATE, 'extra', { extra_id: 4 }),
    entry('2026-11-23', NIGHT, 'pattern'),
  ];
  const now = 9 * 60 + 58;
  const html = plain(personRowHtml(dayOf('2026-11-25', entries, now), { now }));
  assert.match(html, /sv-lesson is-now"[^]*?sv-lesson__name">Englisch<\/span><span class="sv-lesson__meta">R7</, 'the running lesson: subject as name, room as meta');
  assert.match(html, /sv-row__state--now">schedule\.views\.running/);
  assert.equal((html.match(/class="sv-lesson[ "]/g) || []).length, 2, 'one line per lesson');
  assert.match(html, /sv-line__name">Late</, 'the extra stands on its own line');
  const after = plain(personRowHtml(dayOf('2026-11-24', entries)));
  assert.match(after, /sv-row__time">schedule\.mine\.until\{"time":"06:00"\}/, 'the night of Monday continues on Tuesday: until 06:00');
  assert.match(after, /schedule\.day\.continuesFrom/);
});

test('the week range loads one day before the week', () => {
  setUp();
  assert.deepEqual(viewState.rangeOf('week', '2026-11-25'), { from: '2026-11-22', to: '2026-11-29' });
});

test('a free marker disappears when the day carries a real shift; extras show as a small "+" line', () => {
  setUp();
  const entries = [entry('2026-11-10', null, 'pattern'), entry('2026-11-10', EARLY, 'pattern'), entry('2026-11-10', LATE, 'extra', { extra_id: 1 })];
  const html = weekCell('2026-11-10', entries);
  assert.doesNotMatch(html, /sv-cell--free|sv-cell__free/);
  assert.match(html, /sv-cell__more">\+ <span class="sv-word"[^>]*>Late</);
  assert.match(monthCell('2026-11-10', entries), /sv-month__more">\+1</);
});

test('a 24-h duty and a night shift continue quietly on the next day, a late shift ending at midnight does not', () => {
  setUp();
  const entries = [entry('2026-11-14', DUTY), entry('2026-11-20', NIGHT), entry('2026-11-22', LATE)];
  for (const [day, time] of [['2026-11-15', '8'], ['2026-11-21', '6']]) {
    const after = new RegExp(`__cont">schedule\\.views\\.freeAfter\\{"time":"${time}"\\}<`);
    assert.match(weekCell(day, entries), after, day);
    assert.doesNotMatch(weekCell(day, entries), /sv-cell__free/, 'the line says it, no second "free"');
    assert.match(monthCell(day, entries), after, day);
  }
  assert.doesNotMatch(weekCell('2026-11-23', entries), /sv-cell__cont/);
  assert.doesNotMatch(weekCell('2026-11-14', entries), /sv-cell__cont/, 'the start day itself carries the shift, not the continuation');
});

test('a night shift on the day before the grid still continues into its first cell', () => {
  setUp();
  const first = viewState.monthGridOf('2026-11-15')[0];
  assert.equal(viewState.rangeOf('month', '2026-11-15').from, '2026-10-25', 'the day before the first cell is loaded');
  assert.match(monthCell(first, [entry('2026-10-25', NIGHT)]), /sv-month__cont/);
});

test('today is marked, outside days recede, weekends are marked, every cell is a keyboard cell', () => {
  setUp();
  const today = monthCell(todayKey(), []);
  assert.match(today, /is-today/);
  assert.match(today, /aria-current="date"/);
  assert.match(monthCell('2026-11-28', []), /is-weekend/);
  assert.match(monthCell('2026-10-30', []), /is-outside/);
  assert.doesNotMatch(monthCell('2026-11-12', []), /is-today|is-outside|is-weekend/);
  assert.match(monthCell('2026-11-01', []), /role="gridcell"[^>]*tabindex="0"/, 'roving tab stop on the chosen day');
  assert.match(monthCell('2026-11-02', []), /tabindex="-1"/);
  assert.match(monthCell('2026-11-02', []), /data-action="sv-month-day" data-date="2026-11-02"/);
});

test('the quick row offers the pattern types, then recent ones, then every absence', () => {
  const patterns = [{ id: 9, user_id: 1, is_active: 1, days: [{ position: 0, shift_type_id: 1 }, { position: 1, shift_type_id: 1 }] }];
  const overrides = [
    { user_id: 1, date_key: '2026-11-01', shift_type_id: 2, updated_at: '2026-11-20T10:00:00Z' }, { user_id: 1, date_key: '2026-11-09', shift_type_id: 3, updated_at: '2026-11-10T10:00:00Z' },
    { user_id: 2, date_key: '2026-11-10', shift_type_id: 4, updated_at: '2026-11-25T10:00:00Z' }, { user_id: 1, date_key: '2026-11-05', shift_type_id: null },
  ];
  assert.deepEqual(sheet.quickTypes(1, /** @type {any} */ ({ types: TYPES, patterns, overrides })).map((type) => type.id), [1, 2, 3, 5], '"recently used" is by when the day was entered, not by its date');
  assert.deepEqual(sheet.quickTypes(7, /** @type {any} */ ({ types: TYPES, patterns, overrides })).map((type) => type.id), [1, 2, 3, 4, 5], 'a new person gets the first types of the household');
});

test('the day sheet names the origin and offers the right footer action', () => {
  const pattern = { id: 9, user_id: 1, name: 'Early week', cycle_length: 7, is_active: 1, days: [] };
  setUp({ patterns: [pattern], overrides: [/** @type {any} */ ({ id: 5, user_id: 1, date_key: '2026-11-04', shift_type_id: 2 })] });
  const html = (/** @type {any} */ entries, date = '2026-11-03') => plain(sheet.daySheetHtml(sheet.newDayDraft(1, date, entries)));
  const fromRotation = html([entry('2026-11-03', EARLY, 'pattern', { pattern_id: 9 })]);
  assert.match(fromRotation, /schedule\.day\.originRotation\{"name":"Early week"\}/);
  assert.doesNotMatch(fromRotation, /data-panel="revert"/, 'nothing to revert on a rotation day');
  const changed = html([entry('2026-11-04', LATE)], '2026-11-04');
  assert.match(changed, /schedule\.day\.originChanged/);
  assert.match(changed, /data-panel="revert"[^>]*>.*schedule\.mine\.backToRotation/s);
  setUp({ patterns: [], overrides: [/** @type {any} */ ({ id: 5, user_id: 1, date_key: '2026-11-04', shift_type_id: 2 })] });
  const entered = html([entry('2026-11-04', LATE)], '2026-11-04');
  assert.match(entered, /schedule\.day\.originEntered/);
  assert.match(entered, /data-panel="revert"[^>]*>.*schedule\.day\.clearDay/s, 'no rotation: "Tag leeren"');
  assert.match(html([], '2026-11-06'), /schedule\.day\.originNone/);
});

test('the day sheet shows the end day of a night / 24-h shift and the custom field values as tags', () => {
  setUp();
  const type = { ...DUTY, fields: [{ id: 7, name: 'Ward' }] };
  const html = plain(sheet.daySheetHtml(sheet.newDayDraft(1, '2026-11-14', [entry('2026-11-14', type, 'override', { field_values: { 7: '3B' } })])));
  assert.match(html, /schedule\.day\.endsOn/);
  assert.match(html, /day-sheet__tag">Ward: 3B</);
  assert.doesNotMatch(sheet.daySheetHtml(sheet.newDayDraft(1, '2026-11-03', [entry('2026-11-03', EARLY)])), /schedule\.day\.endsOn/);
});

test('the read-only sheet is the detail view: origin, shift with times, note, field values and extras - and nothing to change', () => {
  const pattern = { id: 9, user_id: 2, name: 'Early week', cycle_length: 7, is_active: 1, days: [] };
  setUp({ patterns: [pattern], overrides: [/** @type {any} */ ({ id: 5, user_id: 2, date_key: '2026-11-04', shift_type_id: 1 })], me: 1 });
  const type = { ...EARLY, fields: [{ id: 7, name: 'Ward' }] };
  const read = (/** @type {string} */ key, /** @type {any[]} */ entries) => plain(sheet.daySheetHtml(sheet.newDayDraft(2, key, entries)));
  const html = read('2026-11-04', [
    entry('2026-11-04', type, 'override', { user_id: 2, note: 'swap with Mia', field_values: { 7: '3B' } }),
    entry('2026-11-04', LATE, 'extra', { user_id: 2, extra_id: 3, note: 'on call' }),
  ]);
  assert.match(html, /schedule\.day\.originChanged/, 'origin');
  assert.match(read('2026-11-06', [entry('2026-11-06', EARLY, 'pattern', { user_id: 2, pattern_id: 9 })]), /schedule\.day\.originRotationRead\{"name":"Early week"\}/, 'a viewer reads no "a change only applies to this day"');
  assert.match(html, /day-sheet__shift-time">calendar\.dayRangeLabel\{"from":"06:00","to":"14:00"\}/, 'the shift with its times');
  assert.match(html, /day-sheet__note">swap with Mia</, 'the note');
  assert.match(html, /day-sheet__tag">Ward: 3B</, 'the custom field values');
  assert.match(html, /day-sheet__badge">schedule\.extraBadgeLabel/, 'the extra shift');
  assert.match(html, /day-sheet__note">on call</, 'the extra shift note');
  assert.doesNotMatch(html, /data-panel="(?!day-prev|day-next)|data-form|btn--danger-outline|day-sheet__types/, 'only the day arrows: no tiles, no actions, no danger action');
  const free = read('2026-11-06', [entry('2026-11-06', null, 'pattern', { user_id: 2, pattern_id: 9 })]);
  assert.match(free, /schedule\.day\.originRotationRead\{"name":"Early week"\}/);
  assert.doesNotMatch(free, /data-panel="change"/);
});

test('the shift card names the shift without repeating the code its tile already shows', () => {
  setUp();
  const html = sheet.daySheetHtml(sheet.newDayDraft(1, '2026-11-03', [entry('2026-11-03', EARLY)]));
  assert.match(html, /day-sheet__shift-name">Early</);
  assert.doesNotMatch(html, /day-sheet__shift-name">E \u00b7/);
});

// Die Zelle sagte "bis 08:00", das Blatt "Freier Tag". Das Blatt zeigt die Fortsetzung von gestern nach derselben Regel.
test('the day sheet shows what continues from yesterday: night and 24-h duty yes, a shift ending at midnight no', () => {
  setUp();
  const fromYesterday = (/** @type {any} */ type) => [entry('2026-11-13', type)];
  const html = (/** @type {any} */ previous) => sheet.daySheetHtml(sheet.newDayDraft(1, '2026-11-14', [], previous));
  assert.match(html(fromYesterday(DUTY)), /day-sheet__shift--cont/, '24-h duty continues');
  assert.match(html(fromYesterday(DUTY)), /schedule\.day\.continuesFrom/);
  assert.match(html(fromYesterday(DUTY)), /schedule\.mine\.until\{[^}]*08:00/, 'with its end');
  assert.match(html(fromYesterday(NIGHT)), /day-sheet__shift--cont/, 'a night continues');
  assert.doesNotMatch(html(fromYesterday(LATE)), /day-sheet__shift--cont/, 'ending at 00:00 is no continuation');
  assert.doesNotMatch(html(fromYesterday(EARLY)), /day-sheet__shift--cont/);
  assert.doesNotMatch(html([]), /day-sheet__shift--cont/);
});

// Was aus der Rotation kommt, ist ueberall zurueckgenommen (gestrichelt), auch im Tagesblatt und im Streifen von Einrichten.
test('rotation shifts are dashed in the day sheet', () => {
  const pattern = { id: 9, user_id: 1, name: 'School', cycle_length: 7, is_active: 1, days: [{ position: 1, shift_type_id: 1 }, { position: 1, shift_type_id: 2 }] };
  setUp({ patterns: [pattern] });
  const sheetOf = (/** @type {string} */ source) => sheet.daySheetHtml(sheet.newDayDraft(1, '2026-11-04', [entry('2026-11-04', EARLY, source)]));
  assert.match(sheetOf('pattern'), /day-sheet__shift sv-shift sv-shift--plan/, 'the sheet draws a rotation shift dashed');
  assert.doesNotMatch(sheetOf('override'), /sv-shift--plan/, 'an entered shift is solid');
});

// x2: die Gruppierung entscheidet, wie viele Zeilen Bearbeiten und Loeschen treffen - ein falscher Verbund loescht fremde Tage.
test('extraGroups(): consecutive identical days merge; a different note, type, offset, field value or a gap splits; same-day extras never merge', () => {
  const row = (/** @type {any} */ id, /** @type {any} */ dateKey, patch = {}) => ({ id, user_id: 7, date_key: dateKey, shift_type_id: 3, note: 'On call', reminder_offset_minutes: 60, field_values: { 1: 'R101' }, ...patch });
  const groups = (/** @type {any} */ rows) => sheet.__test.extraGroups(rows, []);
  assert.deepEqual(groups([row(1, '2027-03-01'), row(2, '2027-03-02'), row(3, '2027-03-03')]).map((g) => [g.from, g.to, g.ids]), [['2027-03-01', '2027-03-03', [1, 2, 3]]]);
  assert.equal(groups([row(1, '2027-03-01'), row(2, '2027-03-01')]).length, 2, 'two extras on one day are a split shift');
  assert.equal(groups([row(1, '2027-03-01'), row(2, '2027-03-02', { note: 'Other' })]).length, 2, 'a different note splits (it would delete the other note\'s days)');
  assert.equal(groups([row(1, '2027-03-01'), row(2, '2027-03-02', { shift_type_id: 4 })]).length, 2, 'a different type splits');
  assert.equal(groups([row(1, '2027-03-01'), row(2, '2027-03-02', { reminder_offset_minutes: 15 })]).length, 2, 'a different reminder offset splits');
  assert.equal(groups([row(1, '2027-03-01'), row(2, '2027-03-02', { field_values: { 1: 'R202' } })]).length, 2, 'different field values split');
  assert.equal(groups([row(1, '2027-03-01'), row(2, '2027-03-03')]).length, 2, 'a gap day splits');
  assert.equal(groups([row(1, '2027-03-01'), row(2, '2027-03-02', { user_id: 8 })]).length, 2, 'another person never merges');
});

// m2: die Tageszahl der Zelle steht in den Ziffern der Sprache, wie die Uhrzeit daneben.
test('the day number of a cell comes from the language numbering helper', () => {
  assert.match(scheduleSource('view-month'), /sv-month__num" aria-hidden="true">\$\{esc\(dayNumberText\(/);
});

// P1a: die EINE Regel (rotationOn) - bei zwei gueltigen Plaenen gewinnt der juengere Beginn.
test('the rotation lookup: of two valid plans the newer start wins', () => {
  const older = { id: 1, user_id: 1, name: 'Old', cycle_length: 7, is_active: 1, valid_from: '2026-01-01', valid_until: null, anchor_date: '2026-11-02', days: [{ position: 0, shift_type_id: 1 }] };
  const newer = { ...older, id: 2, name: 'New', valid_from: '2026-11-01', days: [{ position: 0, shift_type_id: 2 }] };
  setUp({ patterns: [older, newer] });
  assert.deepEqual(rotationTypeIdsOn(1, '2026-11-30', shell.scheduleState().patterns), [2]);
});

test('a foreign person is read-only: no tiles, no revert', () => {
  setUp({ overrides: [/** @type {any} */ ({ id: 5, user_id: 2, date_key: '2026-11-04', shift_type_id: 2 })], me: 1 });
  const html = sheet.daySheetHtml(sheet.newDayDraft(2, '2026-11-04', [entry('2026-11-04', LATE, 'override', { user_id: 2 })]));
  assert.doesNotMatch(html, /data-panel="(?:change|revert|extra|absence)/);
  const own = sheet.daySheetHtml(sheet.newDayDraft(1, '2026-11-04'));
  assert.match(own, /data-panel="change"/);
  setUp({ me: 1, admin: true });
  assert.match(sheet.daySheetHtml(sheet.newDayDraft(2, '2026-11-04')), /data-panel="change"/, 'an admin may change others');
});

// ---------------------------------------------------------------- Schreiben

function stubWrites({ failPut = null, entries = /** @type {any[]} */ ([]) } = {}) {
  const /** @type {any[]} */ writes = [];
  let /** @type {any} */ undo = null;
  /** @type {any} */ (globalThis).__apiStub = /** @type {any} */ ({
    // Writes read the day anew first: the server holds what the page was set up with.
    get: async (/** @type {string} */ path) => (path.startsWith('/schedule/entries') ? { data: { entries } } : { data: structuredClone(shell.scheduleState().overrides) }),
    put: async (/** @type {any} */ path, /** @type {any} */ body) => {
      writes.push({ path, body });
      if (/** @type {any} */ (failPut)?.(path, body)) throw new Error('boom');
      const day = /\/schedule\/days\/(.+)$/.exec(path)?.[1];
      if (!day) return { data: { written: 1, cleared: 0 } };
      const old = shell.scheduleState().overrides.find((/** @type {any} */ row) => row.date_key === day);
      const main = old ? { shift_type_id: old.shift_type_id, note: old.note, field_values: old.field_values } : null;
      return { data: { entries: [], previous: { user_id: body.user_id, main } } };
    },
  });
  globalThis.window = /** @type {any} */ ({ yuvomi: /** @type {any} */ ({ showToast: (/** @type {any} */ message, /** @type {any} */ type, /** @type {any} */ duration, /** @type {any} */ action) => { undo = typeof action === 'function' ? action : action?.onClick; return true; } }) });
  return { writes, undo: () => undo };
}
const shift = (/** @type {number | null} */ typeId) => /** @type {any} */ ([{ kind: 'shift', typeId }]);
const done = () => { delete /** @type {any} */ (globalThis).__apiStub; delete /** @type {any} */ (globalThis).window; };
const refreshed = () => { const calls = { n: 0 }; /** @type {any} */ (calls).fn = async () => { calls.n += 1; }; return calls; };

/** What an undo sends for a row: every key named, so nothing the day holds now stays behind. */
const backDay = (/** @type {Record<string, unknown>} */ row) => ({ note: null, field_values: {}, start_time: null, end_time: null, keep_lessons: false, ...row });

/** The toasts without an action, as [message, type]; call after the write that offers the undo. */
function reports() {
  const /** @type {any[]} */ toasts = [];
  const showToast = globalThis.window.yuvomi.showToast;
  globalThis.window.yuvomi.showToast = (message, type, duration, action) => { if (!action) toasts.push([message, type]); return showToast(message, type, duration, action); };
  return toasts;
}

// Werte eines abgehaengten Feldes (hier 9) kehren nie zum Server zurueck, und "x von y" steht in EINEM Toast
// zusammen mit dem Fehler und einem gescheiterten Neuladen.
test('Undo is one request; refused (400) it goes day by day, names the day that stays away and reports once', async () => {
  const rows = [
    { id: 5, user_id: 1, date_key: '2026-11-04', shift_type_id: 3, note: null, field_values: { 7: '3B', 9: 'stale' } },
    { id: 6, user_id: 1, date_key: '2026-11-05', shift_type_id: 3, note: 'n', field_values: {}, start_time: '07:00', end_time: '09:00', keep_lessons: true },
  ];
  setUp({ overrides: /** @type {any} */ (rows) });
  const { writes, undo } = stubWrites({ failPut: /** @type {any} */ ((/** @type {any} */ _path, /** @type {any} */ body) => body.days.some((/** @type {any} */ day) => day.date_key === '2026-11-05')) });
  try {
    await sheet.revertDays({ userId: 1, rows, refresh: async () => { throw new Error('offline'); }, ask: async () => true });
    const toasts = reports();
    // A refusal, not a lost answer.
    const put = /** @type {any} */ (globalThis).__apiStub.put;
    /** @type {any} */ (globalThis).__apiStub.put = async (/** @type {any} */ path, /** @type {any} */ body) => { try { return await put(path, body); } catch (error) { throw Object.assign(/** @type {Error} */ (error), { status: 400 }); } };
    await undo()();
    assert.equal(writes.length, 4, 'clearing, ONE request back, and only after its refusal the two days singly');
    assert.deepEqual(writes.slice(2).map((write) => write.body.days.map((/** @type {any} */ day) => day.date_key)), [['2026-11-04'], ['2026-11-05']]);
    assert.deepEqual(writes[1], { path: '/schedule/overrides/bulk', body: { user_id: 1, clear: [], days: [
      backDay({ date_key: '2026-11-04', shift_type_id: 3, field_values: { 7: '3B' } }),
      backDay({ date_key: '2026-11-05', shift_type_id: 3, note: 'n', start_time: '07:00', end_time: '09:00', keep_lessons: true }),
    ] } });
    assert.equal(toasts.length, 1, 'ONE toast');
    assert.match(toasts[0][0], /schedule\.day\.restoredPartial\{[^}]*"restored":1[^}]*"total":2/, 'x of y');
    assert.match(toasts[0][0], /schedule\.day\.notRestoredDays\{"days":"[^"]*2026-11-05/, 'the day is named');
    assert.match(toasts[0][0], /common\.savedReloadFailed/, 'with the failed reload in the same sentence');
    assert.doesNotMatch(toasts[0][0], /notRestoredFor/, 'one person needs no name');
  } finally { done(); }
});

test('Undo for two persons is one request each, sent together, and names who was not restored', async () => {
  setUp();
  const { writes, undo } = stubWrites();
  try {
    sheet.offerDaysUndo('saved', [{ userId: 1, previous: [], clear: ['2026-11-04'] }, { userId: 2, previous: [{ date_key: '2026-11-04', shift_type_id: 3 }], clear: ['2026-11-05'] }], async () => {});
    const toasts = reports();
    const /** @type {any[]} */ sent = [];
    let release = () => {};
    const gate = new Promise((resolve) => { release = () => resolve(null); });
    /** @type {any} */ (globalThis).__apiStub.put = async (/** @type {any} */ path, /** @type {any} */ body) => {
      sent.push(body);
      await gate;
      if (body.user_id === 2) throw Object.assign(new Error('no'), { status: 403 });
      return { data: {} };
    };
    const running = undo()();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(sent.length, 2, 'both are on the way before either has answered: closing the page loses none');
    release();
    await running;
    assert.equal(writes.length, 0);
    assert.deepEqual(sent[1], { user_id: 2, days: [backDay({ date_key: '2026-11-04', shift_type_id: 3 })], clear: ['2026-11-05'] });
    assert.match(toasts[0][0], /"restored":1[^}]*"total":3/);
    assert.match(toasts[0][0], /schedule\.day\.notRestoredFor\{"names":/);
  } finally { done(); }
});

test('more than 366 days go in several requests, and only what arrived counts', async () => {
  setUp();
  const /** @type {any[]} */ sent = [];
  const dates = Array.from({ length: 400 }, (_, index) => shiftDateKey('2027-01-01', index));
  stubWrites();
  /** @type {any} */ (globalThis).__apiStub.put = async (/** @type {any} */ _path, /** @type {any} */ body) => {
    sent.push(body);
    if (sent.length === 2) throw Object.assign(new Error('no'), { status: 409 });
    return { data: {} };
  };
  try {
    const result = await sheet.restoreOverrides(1, dates.slice(0, 380).map((date_key) => ({ date_key, shift_type_id: 3 })), dates.slice(380));
    assert.deepEqual(sent.map((body) => body.days.length + body.clear.length), [366, 34]);
    assert.deepEqual([result.restored, result.total, result.failures.length], [366, 400, 1], 'never all when a part failed');
  } finally { done(); }
});

test('a lost answer to the undo: the days are read, and only what is there counts as restored', async () => {
  const rows = [{ user_id: 1, date_key: '2026-11-04', shift_type_id: 3, note: 'swap with Mia', field_values: { 7: '3B' } }];
  for (const arrived of [true, false]) {
    setUp({ overrides: /** @type {any} */ (arrived ? rows : [{ ...rows[0], note: null }]) });
    stubWrites();
    /** @type {any} */ (globalThis).__apiStub.put = async () => { throw new Error('offline'); };
    try {
      const result = await sheet.restoreOverrides(1, rows, ['2026-11-05']);
      assert.deepEqual([result.restored, result.failures.length], arrived ? [2, 0] : [0, 1], String(arrived));
    } finally { done(); }
  }
});

const PREVIOUS = { id: 5, user_id: 1, date_key: '2026-11-04', shift_type_id: 3, note: 'swap with Mia', field_values: { 7: '3B', 8: 'x' } };

test('one tap on a rotation day writes that day; Undo removes it again (the rotation is back)', async () => {
  setUp();
  const { writes, undo } = stubWrites();
  try {
    await sheet.__test.sendDay(1, '2026-11-03', shift(2), { refresh: async () => {} });
    assert.deepEqual(writes, [{ path: '/schedule/days/2026-11-03', body: { user_id: 1, main: { shift_type_id: 2, note: null, field_values: {} } } }]);
    await undo()();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(writes[1], { path: '/schedule/days/2026-11-03', body: { user_id: 1, main: null } });
    assert.equal(writes.length, 2, 'a rotation day has nothing else to restore');
  } finally { done(); }
});

test('Undo on a day that had an override restores it EXACTLY: type, note and field values, in one call', async () => {
  setUp({ overrides: [PREVIOUS] });
  const { writes, undo } = stubWrites();
  try {
    await sheet.__test.sendDay(1, '2026-11-04', shift(null), { refresh: async () => {} });
    assert.deepEqual(writes[0].body.main, { shift_type_id: null, note: 'swap with Mia', field_values: {} }, 'one tap on "Frei" writes a null type and keeps the note');
    await undo()();
    await new Promise((resolve) => setTimeout(resolve, 10));
    // The field 8 has no place in the shift type any more and is not sent back.
    assert.deepEqual(writes[1], { path: '/schedule/days/2026-11-04', body: { user_id: 1, main: { shift_type_id: 3, note: 'swap with Mia', field_values: { 7: '3B', 8: 'x' } } } });
    assert.equal(writes.length, 2);
  } finally { done(); }
});

test('a failed reload keeps Undo: the app shows ONE feedback toast, so the error must not replace it', async () => {
  setUp();
  const { writes } = stubWrites();
  // Wie der echte Toast: hoechstens einer steht, ein neuer ersetzt den alten.
  let current = null;
  globalThis.window.yuvomi.showToast = (message, type, duration, action, { handle } = {}) => {
    current = { message, type, undo: typeof action === 'function' ? action : action?.onClick };
    const shown = current;
    if (handle) handle.setMessage = (/** @type {any} */ text) => { shown.message = text; };
    return true;
  };
  try {
    await sheet.__test.sendDay(1, '2026-11-03', shift(2), { refresh: async () => { throw new Error('reload failed'); } });
    assert.equal(writes.length, 1);
    assert.equal(typeof /** @type {any} */ (current)?.undo, 'function', 'the toast that stands still carries Undo');
    assert.notEqual(/** @type {any} */ (current).type, 'danger', 'no error toast replaced it');
    assert.match(/** @type {any} */ (current).message, /schedule\.day\.changed/, 'the Undo text is still the action');
    assert.ok(/** @type {any} */ (current).message.length > /** @type {any} */ (current).message.indexOf('}') + 1, 'and carries the error sentence after it');
    await /** @type {any} */ (current).undo();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(writes.length, 2, 'Undo still works after the failed reload');
  } finally { done(); }
});

test('a failed write says so and offers no Undo', async () => {
  setUp();
  const /** @type {any[]} */ shown = [];
  /** @type {any} */ (globalThis).__apiStub = /** @type {any} */ ({ get: async () => ({ data: [] }), put: async () => { throw new Error('boom'); } });
  globalThis.window = /** @type {any} */ ({ yuvomi: /** @type {any} */ ({ showToast: (/** @type {any} */ message, /** @type {any} */ type, /** @type {any} */ _duration, /** @type {any} */ action) => { shown.push({ message, type, action }); return true; } }) });
  try {
    assert.equal(await sheet.__test.sendDay(1, '2026-11-03', shift(2), { refresh: async () => {} }), false);
    assert.equal(shown.length, 1);
    assert.equal(shown[0].type, 'danger');
    assert.match(shown[0].message, /schedule\.views\.notSaved/);
    assert.ok(!shown[0].action, 'no Undo');
  } finally { done(); }
});

test('"Back to rotation" on one day asks nothing and Undo restores note and field values; a week always asks', async () => {
  const pattern = { id: 9, user_id: 1, name: 'Early week', cycle_length: 7, is_active: 1, days: [] };
  const rows = [PREVIOUS, { id: 6, user_id: 1, date_key: '2026-11-05', shift_type_id: null, note: null, field_values: {} }];
  setUp({ patterns: [pattern], overrides: /** @type {any} */ (rows) });
  const { writes, undo } = stubWrites();
  const reload = refreshed();
  try {
    let asked = 0;
    const ask = async (/** @type {any} */ title, /** @type {any} */ options) => { asked += 1; /** @type {any} */ (ask).last = options; return ask.answer; };
    assert.equal(await sheet.revertDays({ userId: 1, rows: [PREVIOUS], refresh: /** @type {any} */ (reload).fn, ask }), true);
    assert.equal(asked, 0, 'a single day: Undo instead of a question');
    assert.deepEqual(writes[0], { path: '/schedule/overrides/bulk', body: { user_id: 1, days: [], clear: ['2026-11-04'] } });
    await undo()();
    assert.deepEqual(writes[1], { path: '/schedule/overrides/bulk', body: { user_id: 1, clear: [], days: [backDay({ date_key: '2026-11-04', shift_type_id: 3, note: 'swap with Mia', field_values: { 7: '3B', 8: 'x' } })] } });

    ask.answer = false;
    assert.equal(await sheet.revertDays({ userId: 1, rows, confirm: true, detail: 'two days', refresh: /** @type {any} */ (reload).fn, ask }), false);
    assert.equal(asked, 1);
    assert.equal(/** @type {any} */ (ask).last.detail, 'two days', 'the question names how many days it touches');
    assert.equal(writes.length, 2, 'declined: nothing written');
    ask.answer = true;
    assert.equal(await sheet.revertDays({ userId: 1, rows, confirm: true, refresh: /** @type {any} */ (reload).fn, ask }), true);
    assert.deepEqual(writes[2].body, { user_id: 1, days: [], clear: ['2026-11-04', '2026-11-05'] });
    await undo()();
    assert.deepEqual(writes.slice(3).map((write) => write.body.days.map((/** @type {any} */ day) => day.date_key)), [['2026-11-04', '2026-11-05']], 'one request for the week');
  } finally { done(); }
});
