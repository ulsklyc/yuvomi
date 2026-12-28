/**
 * Module: the People view, a column per household member (#1062)
 * Purpose: which columns and rows the view draws, where each entry lands, what
 *          the "+" prefills, and that phones are not offered the view.
 * Run: npm run test:calendar-people
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

// The page asks `window` for icons and media queries; `phone` switches the width.
let phone = false;
globalThis.window = /** @type {any} */ ({ matchMedia: () => ({ matches: phone }) });
/** @type {Map<string, string>} */
const store = new Map();
globalThis.localStorage = /** @type {any} */ ({
  getItem: (/** @type {string} */ k) => store.get(k) ?? null,
  setItem: (/** @type {string} */ k, /** @type {string} */ v) => store.set(k, v),
  removeItem: (/** @type {string} */ k) => store.delete(k),
});

const { __test: cal } = await import('../public/pages/calendar/index.ts');
const { rememberFocus, focusRestoreTarget } = await import('../public/components/dialog-focus.ts');
const { setDisplayTimeZone } = await import('../public/shared/timezone.ts');

const ANNA = { id: 1, display_name: 'Anna', color: '#1D4ED8' };
const BEN = { id: 2, display_name: 'Ben', color: '#047857' };
const ev = (/** @type {number} */ id, /** @type {string} */ title, /** @type {string} */ start, /** @type {string} */ end, /** @type {object[]} */ who = [], extra = {}) => ({
  id, title, start_datetime: start, end_datetime: end, all_day: start.includes('T') ? 0 : 1, assigned_users: who, ...extra,
});

const WEEK = {
  cursor: '2026-12-23', today: '2026-12-23', weekStart: 1, view: /** @type {'people'} */ ('people'), users: [ANNA, BEN], currentUserId: 1,
  layerHolidays: true, layerSchool: true, layerSchedule: true, layerWaste: true, layerBirthdays: true,
  assignedToMe: false, people: new Set(), hiddenSources: new Map(), wasteVisibleTypeIds: new Set(),
  scheduleDisplay: /** @type {'blocks'} */ ('blocks'), holidays: [], scheduleEntries: [], tasks: [], wasteOccurrences: [], events: [],
};

/** The drawn markup of the view under the given state. */
function draw(/** @type {Record<string, unknown>} */ state = {}) {
  let html = '';
  const container = /** @type {HTMLElement} */ (/** @type {unknown} */ ({
    replaceChildren() { html = ''; },
    insertAdjacentHTML(/** @type {string} */ _where, /** @type {string} */ chunk) { html += chunk; },
    querySelector: () => ({ addEventListener() {}, scrollTo() {} }),
  }));
  const saved = { ...cal.state };
  try {
    Object.assign(cal.state, WEEK, state);
    cal.renderPeopleView(container);
  } finally {
    Object.assign(cal.state, saved);
  }
  return html;
}

/** The column heads, as their person keys. */
const columns = (/** @type {string} */ html) => [...html.matchAll(/<th scope="col" class="cal-people__person" data-person="([^"]+)"/g)].map((m) => m[1]);
/** The markup of one day's cell of one column. */
const cell = (/** @type {string} */ html, /** @type {string} */ date, /** @type {string|number} */ person) =>
  new RegExp(`<td class="cal-people__cell" data-date="${date}" data-person="${person}">([\\s\\S]*?)</td>`).exec(html)?.[1] ?? '';
const titles = (/** @type {string} */ markup) => [...markup.matchAll(/class="cal-people__title">([^<]+)</g)].map((m) => m[1]);
/** The days on which a title stands in a column. */
const daysOf = (/** @type {string} */ html, /** @type {string|number} */ person, /** @type {string} */ title) =>
  [...html.matchAll(/<tbody class="cal-people__day" data-date="([^"]+)"/g)].map((m) => m[1])
    .filter((date) => titles(cell(html, date, person)).includes(title));
const across = (/** @type {string} */ html) => [...html.matchAll(/<td class="cal-people__across"[^>]*data-date="([^"]+)"[^>]*>([\s\S]*?)<\/td>/g)];

test('one column for the whole family and one per member, seven days, empty ones too', () => {
  const html = draw();
  assert.deepEqual(columns(html), ['none', '1', '2']);
  assert.deepEqual([...html.matchAll(/<tbody class="cal-people__day" data-date="([^"]+)"/g)].map((m) => m[1]),
    ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27']);
  assert.equal((html.match(/<td class="cal-people__cell"/g) ?? []).length, 21);
  assert.match(html, /<th scope="row"[^>]*>/);
  assert.match(html, /style="--cal-people-cols:3"/);
});

test('a week that starts on Sunday starts there', () => {
  assert.match(draw({ weekStart: 0 }), /<tbody class="cal-people__day" data-date="2026-12-20"/);
  assert.deepEqual(cal.getRangeForView('people', '2026-12-23'), { from: '2026-12-21', to: '2026-12-27' });
  assert.deepEqual(cal.periodStepOf('people', {}), { unit: 'week', days: 7 });
});

test('several assignees: the event stands in each of their columns, unassigned in Whole family', () => {
  const html = draw({ events: [
    ev(1, 'Swim', '2026-12-22T17:00:00', '2026-12-22T18:00:00', [ANNA, BEN]),
    ev(2, 'Bins', '2026-12-22', '2026-12-22'),
  ] });
  assert.deepEqual(titles(cell(html, '2026-12-22', 1)), ['Swim']);
  assert.deepEqual(titles(cell(html, '2026-12-22', 2)), ['Swim']);
  assert.deepEqual(titles(cell(html, '2026-12-22', 'none')), ['Bins']);
  assert.match(cell(html, '2026-12-22', 1), /class="cal-people__time">[^<]*17:00/);
});

test('every copy of a shared event is told apart, so focus finds the one it came from (#3875)', () => {
  const html = draw({ events: [ev(1, 'Trip', '2026-12-22', '2026-12-23', [ANNA, BEN])] });
  const copies = [...html.matchAll(/<div class="cal-people__event" data-id="1"([^>]*?) style=/g)].map((m) => m[1].trim());
  assert.equal(copies.length, 4);
  assert.equal(new Set(copies).size, 4);
  assert.equal(copies[0], 'data-copy-column="1" data-copy-date="2026-12-22"');
});

/** The drawn events as elements, with the data fields and the row the focus search reads. */
const eventNodes = (/** @type {string} */ html, connected = true) => [...html.matchAll(/<div class="(cal-people__event)"([^>]*)>/g)].map(([, cls, attrs]) => {
  const dataset = Object.fromEntries([...attrs.matchAll(/ data-([\w-]+)="([^"]*)"/g)]
    .map(([, name, value]) => [name.replace(/-(\w)/g, (_m, c) => c.toUpperCase()), value]));
  /** @type {any} */
  const node = { tagName: 'DIV', id: '', isConnected: connected, dataset, focus() {}, getAttribute: () => cls, hasAttribute: () => true };
  node.closest = () => node;
  return node;
});

/** Where focus goes when the page redraws from one state to the other: [column, day], or 'page'. */
const focusAfter = (/** @type {object[]} */ before, /** @type {number} */ from, /** @type {object[]} */ after) => {
  const page = { id: 'main-content', hasAttribute: () => true };
  const opened = eventNodes(draw({ events: before }), false);
  let drawn = opened;
  const saved = globalThis.document;
  globalThis.document = /** @type {any} */ ({ body: {}, getElementById: (/** @type {string} */ id) => (id === 'main-content' ? page : null), getElementsByTagName: () => drawn });
  try {
    const memo = rememberFocus(opened[from]);
    drawn = eventNodes(draw({ events: after }));
    /** @type {any} */
    const target = focusRestoreTarget(memo);
    return target === page ? 'page' : [target.dataset.copyColumn, target.dataset.copyDate];
  } finally {
    globalThis.document = saved;
  }
};

test('focus returns to the copy it came from, and follows an event to another column or day (#3875)', () => {
  const on = (/** @type {object[]} */ who, day = '2026-12-22', id = 1) => ev(id, 'Trip', `${day}T10:00`, `${day}T11:00`, who);
  assert.deepEqual(focusAfter([on([ANNA, BEN])], 1, [on([ANNA, BEN])]), ['2', '2026-12-22'], 'the same copy');
  assert.deepEqual(focusAfter([on([ANNA])], 0, [on([BEN])]), ['2', '2026-12-22'], 'another person');
  assert.deepEqual(focusAfter([on([ANNA, BEN])], 1, [on([ANNA])]), ['1', '2026-12-22'], 'only the other copy is left');
  assert.deepEqual(focusAfter([on([ANNA])], 0, [on([ANNA], '2026-12-24')]), ['1', '2026-12-24'], 'moved to another day');
  // Two occurrences of a series: the one that was open changes the person.
  const series = (/** @type {object[]} */ first) => [on(first), on([ANNA], '2026-12-23')];
  assert.deepEqual(focusAfter(series([ANNA]), 0, series([BEN])), ['2', '2026-12-22'], 'one occurrence of a series');
  // Saving one occurrence of a shared series gives it a new id: the others are not it.
  assert.equal(focusAfter([on([ANNA, BEN]), on([ANNA, BEN], '2026-12-24')], 0,
    [on([ANNA, BEN], '2026-12-22', 9), on([ANNA, BEN], '2026-12-24')]), 'page', 'never another occurrence');
  assert.equal(focusAfter([on([ANNA]), on([ANNA], '2026-12-24')], 0,
    [on([ANNA], '2026-12-22', 9), on([ANNA], '2026-12-24')]), 'page', 'never another occurrence, with one person either');
  assert.equal(focusAfter([on([ANNA])], 0, [on([ANNA, BEN], '2026-12-24')].map((e) => ({ ...e, id: 9 }))), 'page');
});

test('the person filter picks the columns; a shared event does not bring a hidden one back', () => {
  const events = [ev(1, 'Swim', '2026-12-22', '2026-12-22', [ANNA, BEN]), ev(2, 'Bins', '2026-12-22', '2026-12-22')];
  const onlyBen = draw({ events, people: new Set([2]) });
  assert.deepEqual(columns(onlyBen), ['2']);
  assert.ok(!onlyBen.includes('>Bins<'));
  assert.deepEqual(columns(draw({ events, people: new Set([1, 'none']) })), ['none', '1']);
  assert.deepEqual(columns(draw({ events, assignedToMe: true })), ['1']);
});

test('"assigned to me" with chosen people keeps their columns and only narrows the entries inside', () => {
  const events = [
    ev(1, 'Swim', '2026-12-22', '2026-12-22', [ANNA, BEN]),
    ev(2, 'Chess', '2026-12-22', '2026-12-22', [BEN]),
    ev(3, 'Bins', '2026-12-22', '2026-12-22'),
  ];
  const ben = draw({ events, assignedToMe: true, people: new Set([2]) });
  assert.deepEqual(columns(ben), ['2']);
  assert.deepEqual(titles(cell(ben, '2026-12-22', 2)), ['Swim']);
  const both = draw({ events, assignedToMe: true, people: new Set([1, 2]) });
  assert.deepEqual(columns(both), ['1', '2']);
  assert.deepEqual(titles(cell(both, '2026-12-22', 1)), ['Swim']);
  assert.deepEqual(titles(cell(both, '2026-12-22', 2)), ['Swim']);
  // Nothing unassigned is mine: the family column would always be empty.
  assert.deepEqual(columns(draw({ events, assignedToMe: true, people: new Set([2, 'none']) })), ['2']);
});

test('somebody who is no household member but is assigned gets a column of their own, without a "+"', () => {
  const guest = { id: 9, display_name: 'Guest', color: '#B91C1C' };
  const html = draw({ events: [ev(1, 'Visit', '2026-12-22', '2026-12-22', [guest])] });
  assert.deepEqual(columns(html), ['none', '1', '2', '9']);
  assert.deepEqual(titles(cell(html, '2026-12-22', 9)), ['Visit']);
  assert.ok(!cell(html, '2026-12-22', 9).includes('data-people-add'));
});

test('multi-day and all-day events stand on every day they cover, also from the week before', () => {
  const html = draw({ events: [ev(1, 'Trip', '2026-12-19', '2026-12-23', [ANNA])] });
  assert.deepEqual(daysOf(html, 1, 'Trip'), ['2026-12-21', '2026-12-22', '2026-12-23']);
});

test('the days are those of the display time zone, across the clock change', () => {
  // Europe/Berlin goes to summer time on 2026-03-29: 22:30Z on the 28th is 23:30 there, on the 29th it is 00:30 of the 30th.
  setDisplayTimeZone('Europe/Berlin');
  try {
    const html = draw({ cursor: '2026-03-28', today: '2026-03-28', events: [
      ev(1, 'Late', '2026-03-28T22:30:00Z', '2026-03-28T22:45:00Z', [ANNA]),
      ev(2, 'Sunday night', '2026-03-29T22:30:00Z', '2026-03-29T22:45:00Z', [ANNA]),
      ev(3, 'Weekend', '2026-03-28', '2026-03-29', [BEN]),
    ] });
    assert.deepEqual(daysOf(html, 1, 'Late'), ['2026-03-28']);
    assert.deepEqual(daysOf(html, 1, 'Sunday night'), []);
    assert.deepEqual(daysOf(html, 2, 'Weekend'), ['2026-03-28', '2026-03-29']);
  } finally {
    setDisplayTimeZone(null);
  }
});

test('at most five lines, then "+n more" that names the day', () => {
  const events = Array.from({ length: 8 }, (_, i) => ev(i + 1, `E${i + 1}`, `2026-12-22T0${i + 1}:00:00`, `2026-12-22T0${i + 1}:30:00`, [ANNA]));
  const full = cell(draw({ events }), '2026-12-22', 1);
  assert.deepEqual(titles(full), ['E1', 'E2', 'E3', 'E4', 'E5']);
  assert.match(full, /data-people-day="2026-12-22"[^>]*>calendar\.moreEvents[^<]*3/);
  assert.ok(!cell(draw({ events: events.slice(0, 5) }), '2026-12-22', 1).includes('calendar.moreEvents'));
});

test('tasks and shifts stand with their person; holidays, birthdays and waste go across', () => {
  const html = draw({
    tasks: [
      { id: 7, title: 'Tax', due_date: '2026-12-24', status: 'open', priority: 'none', assigned_users: [BEN] },
      { id: 8, title: 'Tree', due_date: '2026-12-24', status: 'open', priority: 'none', assigned_users: [] },
    ],
    scheduleEntries: [{ user_id: 1, date_key: '2026-12-24', source: 'pattern', shift_type_id: 1, shift_type: { id: 1, name: 'Early', short_code: 'F', start_time: '06:00', end_time: '14:00', color: '#047857', icon: null, fields: [] }, crosses_midnight: false, is_free: false, note: null, field_values: {} }],
    holidays: [{ name: 'Christmas Day', start_date: '2026-12-25', end_date: '2026-12-25', type: 'public', color: '#3B82F6' }],
    wasteOccurrences: [{ date_key: '2026-12-26', type_id: 1, type_name: 'Paper', type_color: '#3B82F6', deep_link: '?d=1' }],
    events: [ev(3, 'Cleo', '2026-12-22', '2026-12-22', [], { birthday_name: 'Cleo' })],
    people: new Set([1, 2]),
  });
  assert.match(cell(html, '2026-12-24', 2), /data-task-id="7"/);
  assert.ok(!html.includes('data-task-id="8"'));
  assert.match(cell(html, '2026-12-24', 1), /schedule-entry/);
  assert.deepEqual(across(html).map((m) => m[1]), ['2026-12-22', '2026-12-25', '2026-12-26']);
  assert.match(across(html)[0][2], /Cleo/);
  assert.match(across(html)[1][2], /Christmas Day/);
  assert.match(across(html)[2][2], /Paper/);
});

test('a shift of household staff, who are no members, gets a column named after them, without a "+"', () => {
  const entry = { user_id: 9, date_key: '2026-12-24', source: 'pattern', shift_type_id: 1, shift_type: { id: 1, name: 'Early', short_code: 'F', start_time: '06:00', end_time: '14:00', color: '#047857', icon: null, fields: [] }, crosses_midnight: false, is_free: false, note: null, field_values: {} };
  const html = draw({ scheduleEntries: [entry], userDirectory: [ANNA, BEN, { id: 9, display_name: 'Nora', color: '#047857' }] });
  assert.deepEqual(columns(html), ['none', '1', '2', '9']);
  assert.match(html, /data-person="9"[\s\S]*?Nora/);
  assert.match(cell(html, '2026-12-24', 9), /schedule-entry/);
  assert.doesNotMatch(cell(html, '2026-12-24', 9), /<button[^>]*cal-people__add/);
});

test('"+" names person and day, and is absent without write permission', async () => {
  const html = draw();
  assert.match(cell(html, '2026-12-22', 2), /data-people-add="2026-12-22" data-person="2"[^>]*aria-label="calendar\.newEvent, Ben, /);
  assert.match(cell(html, '2026-12-22', 'none'), /data-people-add="2026-12-22" data-person="none"[^>]*aria-label="calendar\.newEvent, calendar\.wholeFamily, /);
  const { setPermissions, clearPermissions } = await import('../public/permissions.ts');
  setPermissions({ modules: { calendar: 'read' } });
  try {
    assert.ok(!draw().includes('data-people-add'));
  } finally {
    clearPermissions();
  }
});

test('the form prefills the person of the column, and nobody for Whole family', () => {
  const saved = { ...cal.state };
  try {
    Object.assign(cal.state, WEEK, { defaultAssignMe: true });
    // The test loader stubs the picker; this hook sees who it was asked to check.
    const picked = (/** @type {number[]|undefined} */ assign) => {
      let ids;
      /** @type {any} */ (globalThis).__renderUserMultiSelect = (/** @type {unknown} */ _users, /** @type {number[]} */ selected) => { ids = selected; return ''; };
      cal.buildEventModalContent({ mode: 'create', event: /** @type {any} */ (null), date: '2026-12-22', assign });
      return ids;
    };
    assert.deepEqual(picked([2]), [2]);
    assert.deepEqual(picked([]), []);
    assert.deepEqual(picked(undefined), [1]);
  } finally {
    Object.assign(cal.state, saved);
  }
});

test('phones are not offered the view, and a stored "People" falls back without being overwritten', () => {
  store.clear();
  cal.setSavedCalendarView('people');
  const [storageKey] = store.keys();
  assert.equal(cal.defaultCalendarView(), 'people');
  phone = true;
  try {
    assert.equal(cal.defaultCalendarView(), 'agenda');
    assert.equal(store.get(storageKey), 'people');
    assert.ok(!cal.viewMenuHtml('agenda').includes('data-cal-view="people"'));
  } finally {
    phone = false;
  }
  assert.match(cal.viewMenuHtml('people'), /data-cal-view="week"[\s\S]*data-cal-view="people"\s+aria-keyshortcuts="p"[\s\S]*data-cal-view="day"/);
});

test('a column head draws the member in their own colour, as /family/members names it', () => {
  /** @type {any[]} */
  const drawn = [];
  /** @type {any} */ (globalThis).__renderAvatarStack = (/** @type {any[]} */ users) => { drawn.push(...users); return ''; };
  try {
    draw({ users: [{ id: 1, display_name: 'Anna', avatar_color: '#1D4ED8' }] });
  } finally {
    delete /** @type {any} */ (globalThis).__renderAvatarStack;
  }
  assert.deepEqual(drawn.map((u) => u.color), ['#1D4ED8']);
});

test('a redraw of the same week keeps the place in the grid, another week starts at the start', () => {
  /** Draws once and hands out what the grid was asked to scroll to and its scroll listener. */
  const mount = (/** @type {string} */ cursor) => {
    /** @type {{ to: number[] | null, scroll: (x: number, y: number) => void }} */
    const seen = { to: null, scroll: () => {} };
    const root = {
      scrollLeft: 0, scrollTop: 0,
      scrollTo(/** @type {number} */ x, /** @type {number} */ y) { seen.to = [x, y]; },
      addEventListener(/** @type {string} */ type, /** @type {() => void} */ fn) {
        if (type === 'scroll') seen.scroll = (x, y) => { root.scrollLeft = x; root.scrollTop = y; fn(); };
      },
    };
    const saved = { ...cal.state };
    try {
      Object.assign(cal.state, WEEK, { cursor });
      cal.renderPeopleView(/** @type {any} */ ({ replaceChildren() {}, insertAdjacentHTML() {}, querySelector: () => root }));
    } finally {
      Object.assign(cal.state, saved);
    }
    return seen;
  };
  mount('2026-12-23').scroll(400, 120);
  assert.deepEqual(mount('2026-12-23').to, [400, 120]);
  assert.equal(mount('2026-12-30').to, null);
});
