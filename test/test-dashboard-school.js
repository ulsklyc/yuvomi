/**
 * Module: dashboard - the school tile ("Heute in der Schule")
 * Purpose: where it is registered, who is on it, what a size shows of a day, what it draws, and that it reads the
 *          slice of the schedule tile instead of a request of its own.
 * Run: npm run test:dashboard-school
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { markupOf } from './lit-markup.js';
import { DESKTOP, PHONE, parseHtml, select, sheet } from './css-cascade.js';
import { withOverview } from './overview-harness/index.js';

register('./test-browser-loader.mjs', import.meta.url);

const widgets = await import('../public/utils/dashboard-widgets.ts');
const { PERMISSION_WIDGETS } = await import('../server/authorize/index.ts');
const { __test } = await import('../public/pages/dashboard/index.ts');
const { renderSchoolWidget, schoolPeople, schoolLayout, loadScheduleSlice } = __test;
const { sessionFingerprint } = await import('../public/pages/dashboard/session/helpers.ts');

const DAY = '2027-01-11';
const clock = (/** @type {number} */ hour, minute = 0) => /** @type {any} */ ({ hour, minute });
const USERS = /** @type {any[]} */ ([{ id: 1, display_name: 'Lena', avatar_color: '#C2410C' }, { id: 2, display_name: 'Tom', avatar_color: '#7C3AED' }, { id: 3, display_name: 'Nora', avatar_color: '#0E7490' }]);
const ORDER = USERS.map((user) => user.id);

let ids = 0;
const lesson = (/** @type {number} */ user, /** @type {string} */ start, /** @type {string} */ end, /** @type {string} */ name, extra = {}) => ({
  user_id: user, date_key: DAY, source: 'plan', plan_id: user * 10, plan_item_id: ++ids,
  plan: { name: 'School', category: 'school', kind: 'timetable' }, lesson: { room: `R${ids}` },
  shift_type: { name, start_time: start, end_time: end, color: '#2563EB' }, ...extra,
});
const cancelled = { cancelled: true, change: { cancelled: true } };
const substitute = { change: { subject_id: 5 }, original: {} };
const day = (/** @type {number} */ user) => ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00'].map((start, i) => lesson(user, start, start.replace(':00', ':45'), `S${i + 1}`));
const shift = (/** @type {number} */ user, /** @type {string} */ name, extra = {}) => ({ user_id: user, date_key: DAY, source: 'override', shift_type: { name, start_time: null, end_time: null }, ...extra });
const schedule = (/** @type {any[]} */ entries, extra = {}) => ({ entries, previous: [], hasTypes: true, people: USERS, hidden: [], ...extra });

/** The people as [id, status or lesson names]. */
const told = (/** @type {any} */ data, hour = 9) => schoolPeople(data, ORDER, hour * 60).map((/** @type {any} */ person) => [person.userId, person.status || person.lessons.map((/** @type {any} */ item) => item.name).join(' ')]);

const draw = (/** @type {any} */ data, size = '1x2', at = clock(9, 10)) => parseHtml(markupOf(renderSchoolWidget(data, USERS, size, at, DAY)));
const text = (/** @type {any} */ node) => node.textContent.replace(/\s+/g, ' ').trim();

test('registration: an opt-in tile of the schedule module, tall, behind the schedule tile', async () => {
  const { MODULE_FOR_WIDGET, widgetLabel } = await import('../public/pages/dashboard/widgets.ts');
  assert.equal(widgets.WIDGET_IDS.indexOf('school'), widgets.WIDGET_IDS.indexOf('schedule') + 1);
  assert.ok(widgets.DEFAULT_HIDDEN_WIDGETS.has('school'), 'a stored layout must not sprout the tile after an update');
  assert.equal(widgets.defaultWidgetSize('school'), '1x2');
  assert.equal(MODULE_FOR_WIDGET.school, 'schedule');
  assert.deepEqual(PERMISSION_WIDGETS.find((w) => w.id === 'school'), { id: 'school', module: 'schedule' });
  assert.equal(widgetLabel('school'), 'dashboard.schoolTitle');
  const [tile] = select(parseHtml(markupOf(renderSchoolWidget(schedule([]), USERS, '1x2'))), '.widget');
  const css = sheet('dashboard.css');
  assert.equal(css.value(tile, '--widget-accent'), css.resolve('var(--module-schedule)'));
});

test('who is on it: lesson plans and rotation timetables, in household order; clubs and shifts are not lessons', () => {
  const club = { user_id: 3, date_key: DAY, source: 'plan', plan: { category: 'club', kind: 'dates' }, shift_type: { name: 'Judo', start_time: '16:00', end_time: '17:00' } };
  const row = (/** @type {number} */ user, /** @type {string} */ name, /** @type {string} */ start) => ({ user_id: user, date_key: DAY, source: 'pattern', shift_type: { name, start_time: start, end_time: start.replace(':00', ':45') } });
  const data = schedule([lesson(2, '08:00', '08:45', 'Maths'), club, row(1, 'B', '09:00'), row(1, 'A', '08:00'), row(3, 'Early shift', '06:00')]);
  assert.deepEqual(told(data), [[1, 'A B'], [2, 'Maths']]);
});

test('a day that is cancelled, and a day that sick or vacation replaces, says so instead of the lessons', () => {
  assert.deepEqual(told(schedule([lesson(1, '08:00', '08:45', 'Maths', cancelled)])), [[1, 'dashboard.schoolAllCancelled']]);
  const hidden = (/** @type {string} */ category) => [{ user_id: 2, plan_id: 20, date_key: DAY, category, kind: category === 'club' ? 'dates' : 'timetable' }];
  assert.deepEqual(told(schedule([shift(2, 'Sick')], { hidden: hidden('school') })), [[2, 'Sick']]);
  assert.deepEqual(told(schedule([shift(2, 'Vacation')], { hidden: hidden('club') })), [], 'an adult on vacation who misses a club is not a pupil');
  assert.deepEqual(told(schedule([lesson(1, '08:00', '08:45', 'Maths'), shift(1, 'Sick')])), [[1, 'Sick']], 'lessons kept beside the absence');
  assert.deepEqual(told(schedule([lesson(1, '08:00', '08:45', 'Maths'), shift(1, 'Doctor', { absence: true })])), [[1, 'Maths']], 'an absence with own times is a part of the day');
});

const names = (/** @type {any} */ layout) => layout.people.map((/** @type {any} */ person) => person.shown.map((/** @type {any} */ item) => item.name));
/** Runs `fn` as on a phone. */
const onPhone = (/** @type {() => void} */ fn) => {
  const window = /** @type {any} */ (globalThis).window;
  try {
    /** @type {any} */ (globalThis).window = { innerWidth: 393, matchMedia: () => ({ matches: true }) };
    fn();
  } finally { /** @type {any} */ (globalThis).window = window; }
};
/** Lena with a cancelled and a substituted lesson, two more pupils with full days. */
const three = () => {
  const lena = day(1);
  lena[3] = lesson(1, '11:00', '11:45', 'S4', cancelled);
  lena[4] = lesson(1, '12:00', '12:45', 'S5', substitute);
  return schoolPeople(schedule([...lena, ...day(2), ...day(3)]), ORDER, 9 * 60 + 10);
};

test('everybody gets a line before anybody gets a second: the running one first, then changes, then what is to come', () => {
  const layout = schoolLayout(three(), '1x2');
  assert.ok(layout.px <= 5 * 54, `${layout.px}px fit the five rows of a tall tile`);
  assert.equal(layout.compact, false);
  const shown = names(layout);
  assert.ok(shown.every((/** @type {string[]} */ list) => list.includes('S2')), 'everybody has the running lesson, the changed pupil too');
  assert.ok(shown[0].includes('S4') && shown[0].includes('S5'), 'then cancelled and changed');
  assert.ok(!shown.flat().includes('S1'), 'what is over goes last');
  for (const person of layout.people) assert.equal(person.shown.length + person.rest, 6, 'what is left out is counted');
  assert.equal(schoolLayout(three(), '2x2').columns, 2, 'wide: side by side');
  assert.equal(schoolLayout(three().slice(0, 1), '2x2').columns, 1);
  // A finished day keeps what was last.
  const over = schoolLayout(schoolPeople(schedule(day(1)), ORDER, 20 * 60), '2x1').people[0];
  assert.deepEqual(over.shown.map((item) => item.name).slice(-1), ['S6']);
  assert.ok(!over.shown.some((item) => item.name === 'S1'));
});

test('a tall tile on the phone takes ten rows, so that whole days fit; the desktop keeps the size rule', () => {
  onPhone(() => {
    for (const size of ['1x2', '2x2']) {
      const layout = schoolLayout(three().slice(0, 2), size);
      assert.deepEqual(names(layout).map((/** @type {string[]} */ list) => list.length), [6, 6], size);
      assert.ok(layout.px > 5 * 54 && layout.px <= 10 * 54, `${layout.px}px`);
      assert.equal(layout.columns, 1);
    }
  });
  assert.ok(schoolLayout(three().slice(0, 2), '1x2').px <= 5 * 54);
});

test('where not everybody gets a lesson, everybody gets one line instead of a head with a number', () => {
  const pupils = Array.from({ length: 4 }, (_, i) => ({ ...three()[1], userId: i + 1 }));
  onPhone(() => {
    for (const size of ['1x1', '2x1']) {
      const layout = schoolLayout(pupils, size);
      assert.ok(layout.compact, size);
      assert.equal(layout.px, 4 * 48, `${size}: the taller phone rows drop nobody`);
      assert.deepEqual([layout.people.length, layout.more], [4, 0], `${size}: the fourth pupil does not drop out`);
    }
  });
  assert.equal(schoolLayout(pupils, '2x1').compact, false, 'side by side on a desktop everybody has a line');
  assert.equal(schoolLayout(pupils, '1x2').compact, false);
});

test('people who do not fit at all are counted', () => {
  const crowd = Array.from({ length: 30 }, (_, i) => ({ userId: i + 1, status: 'Sick', lessons: [] }));
  for (const size of ['1x1', '1x2', '2x1']) {
    const layout = schoolLayout(crowd, size);
    assert.ok(layout.more > 0 && layout.people.length + layout.more === 30, size);
  }
});

test('a day without lessons to show says it in the head line, and the title is never cut', () => {
  const tile = draw(schedule([lesson(1, '08:00', '08:45', 'Maths', cancelled)]));
  const [status] = select(tile, '.school-tile__status');
  assert.equal(text(status), 'dashboard.schoolAllCancelled');
  assert.equal(status.parentNode?.getAttribute('class'), 'school-tile__head');
  assert.equal(select(tile, '.school-tile__range').length, 0);
  const css = sheet('dashboard.css');
  const page = parseHtml(`<div class="dashboard">${markupOf(renderSchoolWidget(schedule([]), USERS, '1x2'))}</div>`);
  assert.equal(css.value(select(page, '.widget__title-text')[0], 'white-space'), 'normal');
});

test('on the phone a whole person is at least 44px high, the desktop stays as it was', () => {
  const css = sheet('dashboard.css');
  const tile = draw(schedule([lesson(1, '08:00', '08:45', 'Maths', cancelled)]));
  const small = draw(schedule([lesson(1, '08:00', '08:45', 'Maths')]), '1x1');
  for (const node of [select(tile, '.school-tile__person')[0], select(small, '.school-tile__person')[0]]) {
    assert.equal(css.value(node, 'min-block-size', { env: PHONE }), '44px');
    assert.notEqual(css.value(node, 'min-block-size', { env: DESKTOP }), '44px');
  }
  assert.equal(css.value(select(small, '.school-tile__person')[0], 'justify-content', { env: PHONE }), null, 'a row stays at the start');
  const away = schoolPeople(schedule([lesson(1, '08:00', '08:45', 'Maths', cancelled)]), ORDER, 9 * 60);
  const pupils = Array.from({ length: 4 }, (_, i) => ({ ...three()[1], userId: i + 1 }));
  assert.deepEqual([schoolLayout(away, '1x2').px, schoolLayout(pupils, '1x1').px], [32, 160]);
  onPhone(() => {
    assert.equal(schoolLayout(away, '1x2').px, 44);
    const compact = schoolLayout(pupils, '2x1');
    assert.deepEqual([compact.people.length, compact.more, compact.px], [4, 0, 4 * 48]);
  });
});

test('the subject comes before the room, the span stays on the first line, initials grow with the type', () => {
  const css = sheet('dashboard.css');
  const tile = draw(schedule([lesson(1, '08:00', '08:45', 'Maths'), lesson(2, '08:00', '08:45', 'Art', cancelled)]));
  assert.equal(css.value(select(tile, '.school-tile__room')[0], 'flex'), '0 100 auto');
  assert.equal(css.value(select(tile, '.school-tile__main')[0], 'flex'), '1 1 auto');
  const [withLessons, status] = select(tile, '.school-tile__head');
  assert.equal(css.value(withLessons, 'flex-wrap'), null);
  assert.equal(css.value(status, 'flex-wrap'), 'wrap');
  assert.match(String(css.value(select(tile, '.school-tile__avatar')[0], 'inline-size')), /^max\(.*2em\)$/);
});

/** The drawn tile as applyRowFill sees it; `fill(k)` gives it room for k more lines and says what then stands. */
const stretched = async (/** @type {any} */ data, size = '1x2') => {
  const { showFillRows } = await import('../public/pages/dashboard/tile-grid.ts');
  const tile = draw(data, size);
  const marks = (/** @type {any} */ node) => {
    const on = new Set();
    return { node, on, dataset: { fillPlace: node.getAttribute('data-fill-place') }, toggleAttribute: (/** @type {string} */ name, /** @type {boolean} */ yes) => { if (yes) on.add(name); else on.delete(name); } };
  };
  const rows = select(tile, '[data-fill-row]').map(marks);
  const within = (/** @type {any} */ scope) => rows.filter((row) => select(scope, '[data-fill-row]').includes(row.node));
  const more = select(tile, '[data-fill-more]').map((node) => {
    const scope = /** @type {any} */ (node.parentNode?.parentNode);
    return Object.assign(marks(node), {
      textContent: text(node), dataset: /** @type {any} */ ({ moreRest: node.getAttribute('data-more-rest'), moreKey: node.getAttribute('data-more-key') }),
      closest: () => ({ querySelectorAll: () => within(scope).filter((row) => row.on.has('data-fill-on')) }), scope,
    });
  });
  const el = /** @type {any} */ ({ dataset: {}, querySelectorAll: (/** @type {string} */ sel) => (sel === '[data-fill-row]' || sel === '[data-fill-place]' ? rows : sel === '[data-fill-more]' ? more : []) });
  const [widget] = select(tile, '.widget');
  return {
    widget, rows,
    fill(/** @type {number} */ k) {
      showFillRows(el, k);
      // Per person: the lines that stand, what "+N weitere" says, and whether it is there at all.
      return select(tile, '.school-tile__person').map((person) => {
        const standing = select(person, '.school-tile__lesson').filter((line) => line.getAttribute('data-fill-row') == null
          || rows.find((row) => row.node === line)?.on.has('data-fill-on'));
        const label = more.find((item) => item.scope === person);
        return { standing: standing.length, says: label && !label.on.has('data-fill-gone') ? label.textContent : '' };
      });
    },
  };
};

test('a stretched tile takes the lines that follow, in the order they are handed out, and "+N" says what is still hidden', async () => {
  const data = schedule([...day(1), ...day(2), ...day(3)]);
  const people = schoolPeople(data, ORDER, 9 * 60 + 10);
  const layout = schoolLayout(people, '1x2');
  assert.deepEqual(layout.extra.map((item) => [item.entry.user_id, item.name]).slice(0, 3), [[1, 'S4'], [2, 'S4'], [3, 'S4']], 'what is to come, round by round');
  assert.equal(layout.extra.at(-1)?.name, 'S1', 'what is over comes last');
  assert.deepEqual(layout.steps, layout.extra.map((_, i) => layout.px + (i + 1) * 24), 'one line higher each');

  const tile = await stretched(data);
  assert.equal(tile.rows.length, layout.extra.length);
  assert.equal(String(tile.widget.getAttribute('data-fill-steps')).split(',').length, layout.extra.length);
  const before = layout.people.map((person) => ({ standing: person.shown.length, says: `dashboard.schoolMore{"count":${person.rest}}` }));
  const told = (/** @type {any} */ state) => state.map((/** @type {any} */ person) => person.standing);
  assert.deepEqual(told(tile.fill(0)), before.map((person) => person.standing));
  const four = tile.fill(4);
  assert.deepEqual(told(four), [before[0].standing + 2, before[1].standing + 1, before[2].standing + 1], 'the first in line, not the first in the document');
  for (const person of four) assert.equal(person.says, `dashboard.schoolMore{"count":${6 - person.standing}}`);
  assert.deepEqual(tile.fill(layout.extra.length), Array(3).fill({ standing: 6, says: '' }), 'all there: no "+N" left');

  onPhone(() => {
    const small = draw(data);
    assert.equal(select(small, '[data-fill-row]').length, 0, 'nothing is stretched on a phone');
    assert.equal(select(small, '.widget')[0].getAttribute('data-fill-steps'), null);
  });
});

test('it draws the running lesson marked by more than colour, a cancelled one struck with its word, and links the day', () => {
  const data = schedule([lesson(1, '08:00', '08:45', 'Maths'), lesson(1, '09:00', '09:45', 'Art'), lesson(1, '10:00', '10:45', 'Latin', cancelled)]);
  const tile = draw(data);
  const [running] = select(tile, '.school-tile__lesson--now');
  assert.equal(text(select(running, '.sr-only')[0]), 'schedule.today.now');
  const css = sheet('dashboard.css');
  assert.equal(css.value(running, 'font-weight'), css.resolve('var(--font-weight-bold)'));
  const [off] = select(tile, '.school-tile__lesson--cancelled');
  assert.equal(css.value(select(off, '.school-tile__name')[0], 'text-decoration'), 'line-through');
  assert.equal(text(select(off, '.school-tile__word')[0]), 'schedule.plans.cancelled');
  assert.equal(text(select(off, '.school-tile__room')[0]), '');
  const [person] = select(tile, '.school-tile__person');
  assert.equal(person.getAttribute('data-route'), `/schedule/day?visit=1&date=${DAY}`);
  assert.equal(person.getAttribute('role'), 'button');
  assert.equal(person.getAttribute('tabindex'), '0');
});

test('the smallest tile has one line per person: now, next or done', () => {
  const data = schedule([lesson(1, '09:00', '09:45', 'Maths'), lesson(2, '11:00', '11:45', 'Art'), lesson(3, '08:00', '08:45', 'Latin')]);
  const lines = select(draw(data, '1x1'), '.school-tile__now').map(text);
  assert.match(lines[0], /^schedule\.today\.now Maths · R\d+$/);
  assert.match(lines[1], /^schedule\.today\.from.* Art · R\d+$/);
  assert.equal(lines[2], 'schedule.today.done');
});

test('nobody with lessons: one quiet line; a failed slice is an error, not a free day', () => {
  assert.match(text(draw(schedule([]))), /dashboard\.schoolEmpty/);
  assert.throws(() => markupOf(renderSchoolWidget(null, USERS, '1x2')), /schedule widget slice failed to load/);
});

test('the slice asks for the replaced days in the same request and keeps those of today', async () => {
  const before = /** @type {any} */ (globalThis).__apiStub;
  /** @type {string[]} */
  const calls = [];
  /** @type {any} */ (globalThis).__apiStub = { get: async (/** @type {string} */ path) => {
    calls.push(path);
    return { data: path.startsWith('/schedule/entries') ? { entries: [], hidden_days: [{ user_id: 2, date_key: DAY }, { user_id: 2, date_key: '2027-01-10' }] } : [] };
  } };
  try {
    const slice = await loadScheduleSlice(DAY);
    assert.deepEqual(slice.hidden.map((row) => row.date_key), [DAY]);
    assert.deepEqual(calls.filter((path) => path.startsWith('/schedule/entries')), [`/schedule/entries?from=2027-01-10&to=${DAY}&hidden_days=1`]);
  } finally { /** @type {any} */ (globalThis).__apiStub = before; }
});

test('a page with only the school tile loads the schedule slice once, and with both tiles too', async () => {
  for (const shown of [['school'], ['schedule', 'school']]) {
    const prefs = { dashboard_widgets: shown.map((id, order) => ({ id, visible: true, size: '1x2', order })), dashboard_follows_default: false };
    await withOverview({ user: { id: 1, role: 'admin', display_name: 'Linda' }, prefs }, async (page) => {
      assert.equal(page.asked.filter((path) => String(path).startsWith('/schedule/entries')).length, 1, shown.join('+'));
    });
  }
});

test('the clock moves the running lesson: the day fingerprint changes at a lesson boundary only with the tile shown', () => {
  const data = /** @type {any} */ ({ schedule: schedule([lesson(2, '08:00', '08:45', 'Maths'), lesson(2, '09:00', '09:45', 'Art')]) });
  const tile = (/** @type {string} */ id, /** @type {boolean} */ visible) => /** @type {any} */ ([{ id, visible }]);
  const at = (/** @type {string} */ hhmm, /** @type {any} */ widgetConfig, /** @type {any} */ phoneWidgetConfig = null) =>
    sessionFingerprint({ data, widgetConfig, phoneWidgetConfig }, new Date(`${DAY}T${hhmm}:00`));
  for (const id of ['school', 'schedule']) {
    assert.notEqual(at('08:30', tile(id, true)), at('09:10', tile(id, true)), id);
    assert.equal(at('08:30', tile(id, false)), at('09:10', tile(id, false)), id);
    assert.notEqual(at('08:30', tile(id, false), tile(id, true)), at('09:10', tile(id, false), tile(id, true)), `${id}, on the phone arrangement only`);
  }
});

// --------------------------------------------------------------------------
// "Heute wichtig": the viewer's own lessons of one plan are one row
// --------------------------------------------------------------------------

const own = (/** @type {number} */ id, /** @type {string} */ start, /** @type {string} */ end, /** @type {any} */ plan = undefined) => ({
  date_key: DAY, source: plan ? 'plan' : 'override', crosses_midnight: false, ...(plan ? { plan } : {}),
  shift_type: { id: plan ? -id : id, name: `S${id}`, short_code: null, start_time: start, end_time: end, color: null, icon: null },
});
const SCHOOL = { id: 7, name: '7b', category: 'school', kind: 'timetable' };
const CLUB = { id: 9, name: 'Judo', category: 'club', kind: 'dates' };
const OWN_SHIFTS = [
  own(1, '08:00', '08:45', SCHOOL), own(2, '08:50', '09:35', SCHOOL), own(3, '12:35', '13:20', SCHOOL),
  own(4, '16:00', '17:00', CLUB), own(5, '17:00', '18:00', CLUB), own(6, '19:00', '21:00'),
];
const viewer = /** @type {any} */ ({ id: 1, display_name: 'Lena' });

test('the today sheet says a day of lessons as one row with their number; clubs and shifts stay', async () => {
  const { collectSourceRows, todaySheetContext } = await import('../public/utils/today-sheet.ts');
  const context = todaySheetContext({ todayKey: DAY, tomorrowKey: '2027-01-12', nowTime: '07:00', viewer, canSeeWidget: () => true });
  const { rows } = collectSourceRows({ myShiftsToday: OWN_SHIFTS }, context);
  const shifts = rows.filter((row) => row.kind === 'shift');
  assert.deepEqual(shifts.map((row) => [row.title, row.sub]), [
    ['schedule.plans.category.school', 'schedule.plans.lessons{"count":3}'], ['S4', 'nav.schedule'], ['S5', 'nav.schedule'], ['S6', 'nav.schedule'],
  ]);
  assert.match(shifts[0].timeLabel, /08:00.*13:20/);
});

test('the bar draws one block for a day of lessons', async () => {
  const { buildTodayTimeline } = await import('../public/pages/dashboard/today/timeline.ts');
  const timeline = buildTodayTimeline({ myShiftsToday: OWN_SHIFTS, users: [viewer] }, { now: new Date(`${DAY}T07:00:00`), includeShifts: true, viewer });
  assert.ok(timeline);
  const blocks = timeline.lanes.flatMap((lane) => lane.items).filter((item) => item.kind === 'shift');
  assert.deepEqual(blocks.map((item) => [item.title, item.start, item.end]), [
    ['schedule.plans.category.school', 8 * 60, 13 * 60 + 20], ['S4', 16 * 60, 17 * 60], ['S5', 17 * 60, 18 * 60], ['S6', 19 * 60, 21 * 60],
  ]);
});

test('one lesson stays as it is', async () => {
  const { lessonDaysOf } = await import('../public/utils/schedule-plan.ts');
  assert.deepEqual(lessonDaysOf(OWN_SHIFTS.slice(0, 1)), OWN_SHIFTS.slice(0, 1));
});
