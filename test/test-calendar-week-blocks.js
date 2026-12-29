/**
 * Module: the week as day blocks (#1757)
 * Purpose: what the calendar's Blocks view shows and which period it stands for:
 *          the seven days in the household's order, every kind of entry on its
 *          day, the calendar's filters, and the create entry of a block.
 * Run: npm run test:calendar-people
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

// The page asks `window` for icons and media queries; this suite draws on a wide screen.
globalThis.window = /** @type {any} */ ({ matchMedia: () => ({ matches: false }) });

const { __test: cal } = await import('../public/pages/calendar/index.ts');
const { alignPeriodGhost, stepFromSwipe } = await import('../public/pages/calendar/views/period-swipe.ts');
const { calHooks } = await import('../public/pages/calendar/state.ts');

/** The seven days a range covers, as the calendar itself steps them. */
const range = (/** @type {string} */ cursor, /** @type {number} */ weekStart) => {
  const before = cal.state.weekStart;
  cal.state.weekStart = weekStart;
  try { return cal.getRangeForView('blocks', cursor); } finally { cal.state.weekStart = before; }
};

test('the view loads the whole week, in the household\'s week start', () => {
  // 2026-12-23 is a Wednesday.
  assert.deepEqual(range('2026-12-23', 1), { from: '2026-12-21', to: '2026-12-27' });
  assert.deepEqual(range('2026-12-23', 0), { from: '2026-12-20', to: '2026-12-26' });
  assert.deepEqual(range('2026-12-23', 6), { from: '2026-12-19', to: '2026-12-25' });
});

test('weeks across the year end and the clock changes keep seven calendar days', () => {
  assert.deepEqual(range('2027-01-01', 1), { from: '2026-12-28', to: '2027-01-03' });
  assert.deepEqual(range('2026-03-29', 1), { from: '2026-03-23', to: '2026-03-29' });
  assert.deepEqual(range('2026-03-29', 0), { from: '2026-03-29', to: '2026-04-04' });
  assert.deepEqual(range('2026-10-25', 1), { from: '2026-10-19', to: '2026-10-25' });
  assert.deepEqual(range('2026-10-25', 0), { from: '2026-10-25', to: '2026-10-31' });
});

test('arrows step by a week on a phone too, and "+" stays inside the shown week', () => {
  assert.deepEqual(cal.periodStepOf('blocks', { mobile: true }), { unit: 'week', days: 7 });
  assert.deepEqual(cal.periodStepOf('blocks', {}), { unit: 'week', days: 7 });
  // Today in the week: today. Another week: its first day.
  assert.equal(cal.newEventDefaultDate('blocks', '2026-12-25', '2026-12-23', 1, { mobile: true }), '2026-12-23');
  assert.equal(cal.newEventDefaultDate('blocks', '2027-01-06', '2026-12-23', 1, { mobile: true }), '2027-01-04');
});

test('a saved choice of the view is kept', () => {
  assert.equal(cal.normalizeCalendarView('blocks', 'agenda'), 'blocks');
});

// --------------------------------------------------------
// What the view draws
// --------------------------------------------------------

const ANNA = { id: 1, display_name: 'Anna' };
const BEN = { id: 2, display_name: 'Ben' };
const ev = (/** @type {number} */ id, /** @type {string} */ title, /** @type {string} */ start, /** @type {string} */ end, extra = {}) => ({
  id, title, start_datetime: start, end_datetime: end, all_day: start.includes('T') ? 0 : 1, assigned_users: [], ...extra,
});

const WEEK = {
  cursor: '2026-12-23', today: '2026-12-23', weekStart: 1, view: /** @type {'blocks'} */ ('blocks'),
  layerHolidays: true, layerSchool: true, layerSchedule: true, layerWaste: true, layerBirthdays: true,
  assignedToMe: false, people: new Set(), hiddenSources: new Set(), wasteVisibleTypeIds: new Set(),
  scheduleDisplay: /** @type {'blocks'} */ ('blocks'), holidays: [], scheduleEntries: [], tasks: [], wasteOccurrences: [], events: [],
};

/** Each block of the drawn week: its day and its own markup. */
function draw(/** @type {Record<string, unknown>} */ state = {}) {
  let html = '';
  const container = /** @type {HTMLElement} */ (/** @type {unknown} */ ({
    replaceChildren() { html = ''; },
    insertAdjacentHTML(/** @type {string} */ _where, /** @type {string} */ chunk) { html += chunk; },
    querySelector: () => ({ addEventListener() {}, querySelectorAll: () => [] }),
  }));
  const saved = { ...cal.state };
  try {
    Object.assign(cal.state, WEEK, state);
    cal.renderBlocksView(container);
  } finally {
    Object.assign(cal.state, saved);
  }
  const parts = html.split(/(?=<div class="cal-block[" ])/).slice(1);
  return parts.map((markup) => ({ date: /data-date="([^"]+)"/.exec(markup)?.[1], markup }));
}
const on = (/** @type {ReturnType<typeof draw>} */ blocks, /** @type {string} */ date) => blocks.find((b) => b.date === date)?.markup ?? '';
/** The titles of a block in reading order. */
const titles = (/** @type {string} */ markup) => [...markup.matchAll(/class="cal-block__title">([^<]+)</g)].map((m) => m[1]);

test('seven blocks, one per day, in the order of the week start', () => {
  assert.deepEqual(draw().map((b) => b.date), ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27']);
  assert.equal(draw({ weekStart: 0 })[0].date, '2026-12-20');
  assert.equal(draw({ weekStart: 6 })[0].date, '2026-12-19');
});

test('all-day entries stand above the timed ones, which are in clock order', () => {
  const blocks = draw({ events: [
    ev(1, 'Late', '2026-12-22T18:00:00', '2026-12-22T19:00:00'),
    ev(2, 'Early', '2026-12-22T08:00:00', '2026-12-22T09:00:00'),
    ev(3, 'Whole day', '2026-12-22', '2026-12-22'),
    ev(4, 'Birthday', '2026-12-22', '2026-12-22', { birthday_name: 'Ben', recurrence_rule: 'FREQ=YEARLY' }),
  ] });
  assert.deepEqual(titles(on(blocks, '2026-12-22')), ['Whole day', 'Birthday', 'Early', 'Late']);
  assert.match(on(blocks, '2026-12-22'), /calendar\.recurringEvent/);
  assert.deepEqual(titles(on(blocks, '2026-12-23')), []);
});

test('a multi-day event stands in every block it covers, also from the week before', () => {
  const blocks = draw({ events: [ev(1, 'Trip', '2026-12-19', '2026-12-22')] });
  assert.deepEqual(blocks.filter((b) => titles(b.markup).includes('Trip')).map((b) => b.date), ['2026-12-21', '2026-12-22']);
  assert.match(on(blocks, '2026-12-21'), /cal-band--before/);
  assert.match(on(blocks, '2026-12-21'), /cal-band--after/);
});

test('the open edges of a multi-day event point only where it goes on', () => {
  const blocks = draw({ events: [ev(1, 'Trip', '2026-12-22', '2026-12-24')] });
  const sides = blocks.map((b) => [...b.markup.matchAll(/cal-band__cont--(before|after)/g)].map((m) => m[1]).join('+')).filter(Boolean);
  assert.deepEqual(sides, ['after', 'before+after', 'before']);
});

test('timed entries show their start time, a night entry says where it ends on the second day', () => {
  const blocks = draw({ events: [ev(1, 'Night', '2026-12-22T22:00:00', '2026-12-23T01:30:00')] });
  assert.match(on(blocks, '2026-12-22'), /class="cal-block__time">[^<]*T22:00/);
  assert.match(on(blocks, '2026-12-23'), /class="cal-block__time">calendar\.spanUntil/);
});

test('an end at midnight and an all-day end date add no extra day', () => {
  const days = (/** @type {string} */ start, /** @type {string} */ end) =>
    draw({ events: [ev(1, 'E', start, end)] }).filter((b) => titles(b.markup).includes('E')).map((b) => b.date);
  assert.deepEqual(days('2026-12-22T22:00:00', '2026-12-23T00:00:00'), ['2026-12-22']);
  // The stored end date of an all-day entry is its last day (import converts exclusive ends).
  assert.deepEqual(days('2026-12-22', '2026-12-22'), ['2026-12-22']);
  assert.deepEqual(days('2026-12-22', '2026-12-23'), ['2026-12-22', '2026-12-23']);
});

test('a multi-day event that goes on into the next week stays open at the week edge', () => {
  const sunday = on(draw({ events: [ev(1, 'Trip', '2026-12-26', '2026-12-29')] }), '2026-12-27');
  assert.match(sunday, /cal-band--before cal-band--after/);
});

test('tasks, holidays and waste collections share the block', () => {
  const blocks = draw({
    tasks: [{ id: 7, title: 'Tax', due_date: '2026-12-24', status: 'open', priority: 'none' }],
    holidays: [{ name: 'Christmas Day', start_date: '2026-12-25', end_date: '2026-12-25', type: 'public', color: '#3B82F6' }],
    wasteOccurrences: [{ date_key: '2026-12-26', type_id: 1, type_name: 'Paper', type_color: '#3B82F6', deep_link: '?d=1' }],
  });
  assert.match(on(blocks, '2026-12-24'), /data-task-id="7"/);
  assert.match(on(blocks, '2026-12-25'), /Christmas Day/);
  assert.match(on(blocks, '2026-12-26'), /waste-occurrence-chip[\s\S]*role="button"[\s\S]*Paper/);
});

test('a shift stands in the block of its day and opens as a button', () => {
  const blocks = draw({ scheduleEntries: [{ user_id: 1, date_key: '2026-12-24', source: 'pattern', shift_type_id: 1, shift_type: { id: 1, name: 'Early', short_code: 'F', start_time: '06:00', end_time: '14:00', color: '#047857', icon: null, fields: [] }, crosses_midnight: false, is_free: false, note: null, field_values: {} }] });
  assert.match(on(blocks, '2026-12-24'), /schedule-entry[^>]*role="button"/);
  assert.equal(blocks.filter((b) => b.markup.includes('schedule-entry')).length, 1);
});

/** A block of 60px whose five entries take 24px each, as the layout would answer. */
function fullBlock() {
  /** @type {{ scrollTop: number, clientHeight: number, readonly scrollHeight: number, children: any[], getBoundingClientRect: () => { top: number } }} */
  const list = { scrollTop: 48, clientHeight: 60, get scrollHeight() { return this.children.filter((e) => !e.hidden).length * 24; }, children: [], getBoundingClientRect: () => ({ top: 0 }) };
  list.children = Array.from({ length: 5 }, (_, i) => ({ hidden: false, getBoundingClientRect: () => ({ bottom: (i + 1) * 24 - list.scrollTop }) }));
  const more = { hidden: true, textContent: '', setAttribute() {} };
  return { list, more, dataset: { date: '2026-12-22' }, querySelector: (/** @type {string} */ sel) => (sel === '.cal-block__more' ? more : list) };
}

test('the drawn view has folded what does not fit before anything else asks, whatever was scrolled', () => {
  const block = fullBlock();
  const container = /** @type {HTMLElement} */ (/** @type {unknown} */ ({
    isConnected: true, replaceChildren() {}, insertAdjacentHTML() {},
    querySelector: () => ({ addEventListener() {}, querySelectorAll: () => [block] }),
  }));
  const saved = { ...cal.state };
  try {
    Object.assign(cal.state, WEEK);
    cal.renderBlocksView(container);
  } finally {
    Object.assign(cal.state, saved);
  }
  assert.deepEqual(block.list.children.map((e) => e.hidden), [false, false, true, true, true]);
  assert.match(block.more.textContent, /3/);
});

test('the person filter and the layer filters of the calendar apply', () => {
  // As everywhere in the calendar, an entry assigned to nobody passes the person filter.
  const events = [
    ev(1, 'Anna only', '2026-12-22', '2026-12-22', { assigned_users: [ANNA] }),
    ev(2, 'Ben only', '2026-12-22', '2026-12-22', { assigned_users: [BEN] }),
    ev(3, 'Birthday', '2026-12-22', '2026-12-22', { birthday_name: 'Cleo' }),
  ];
  assert.deepEqual(titles(on(draw({ events, people: new Set([2]) }), '2026-12-22')), ['Ben only', 'Birthday']);
  assert.deepEqual(titles(on(draw({ events, layerBirthdays: false }), '2026-12-22')), ['Anna only', 'Ben only']);
});

test('each entry is a button that names its day, and each block opens and adds its day', () => {
  const blocks = draw({ events: [ev(1, 'Dentist', '2026-12-22T08:00:00', '2026-12-22T09:00:00')] });
  const tuesday = on(blocks, '2026-12-22');
  assert.match(tuesday, /role="button" tabindex="0" aria-label="Dentist, [^"]*calendar\.dayLongTuesday/);
  assert.match(tuesday, /<button[^>]*data-block-open="2026-12-22"/);
  assert.match(tuesday, /<button[^>]*data-block-add="2026-12-22"[^>]*aria-label="calendar\.newEvent, calendar\.dayLongTuesday/);
  assert.match(tuesday, /<button[^>]*data-block-more="2026-12-22"[^>]*hidden/);
});

test('without the right to write no block offers "+"', async () => {
  const { setPermissions, clearPermissions } = await import('../public/permissions.ts');
  setPermissions({ modules: { calendar: 'read' } });
  try {
    assert.ok(draw().every((b) => !b.markup.includes('data-block-add')));
  } finally {
    clearPermissions();
  }
});

test('titles are escaped', () => {
  const blocks = draw({ events: [ev(1, '<img src=x>', '2026-12-22', '2026-12-22')] });
  assert.ok(!on(blocks, '2026-12-22').includes('<img src=x>'));
});

// --------------------------------------------------------
// The head of the page
// --------------------------------------------------------

/** The period title of the toolbar for a day of the week. */
function title(/** @type {string} */ cursor) {
  const label = /** @type {{ textContent: string }} */ ({ textContent: '' });
  const saved = { ...cal.state };
  const container = /** @type {HTMLElement} */ (/** @type {unknown} */ ({
    querySelector: (/** @type {string} */ sel) => (sel === '#cal-label' ? label : null),
    querySelectorAll: () => [],
  }));
  try {
    Object.assign(cal.state, WEEK, { cursor });
    cal.setContainerForTest(container);
    cal.updateLabel();
  } finally {
    Object.assign(cal.state, saved);
  }
  return label.textContent;
}

test('the period title names the seven days, with both years across the year end', () => {
  assert.match(title('2026-12-23'), /calendar\.dayRangeLabel.*2026-12-21.*2026-12-27/);
  assert.match(title('2027-01-01'), /"from":"[^"]*2026[^"]*".*"to":"[^"]*2027/);
});

test('over the year end the phone has a form without years to fall back on', () => {
  const saved = { ...cal.state };
  try {
    Object.assign(cal.state, WEEK, { cursor: '2026-12-30' });
    assert.equal(cal.periodLabelFallbacks().length, 1);
    // A week wholly in another year keeps its year.
    Object.assign(cal.state, { cursor: '2027-02-10' });
    assert.equal(cal.periodLabelFallbacks().length, 0);
  } finally {
    Object.assign(cal.state, saved);
  }
});

test('the view is the third entry of the view switcher and has a key', () => {
  const items = [...cal.viewMenuHtml('blocks').matchAll(/data-cal-view="(\w+)"\s+aria-keyshortcuts="(\w)"/g)].map((m) => `${m[1]}:${m[2]}`);
  assert.deepEqual(items, ['month:m', 'week:w', 'blocks:b', 'people:p', 'day:d', 'agenda:a']);
});

test('a swiped-in week stands as far down as the old one: here the panel is the scrollport (#3886)', () => {
  const panel = (/** @type {number} */ scrollTop) => /** @type {any} */ ({
    scrollTop, style: {}, matches: (/** @type {string} */ s) => s === '.page-scrollport',
    querySelector: () => null, querySelectorAll: () => [], getBoundingClientRect: () => ({ top: 100, width: 700 }),
  });
  const live = panel(120);
  const ghost = panel(0);
  const before = cal.state.view;
  cal.state.view = 'blocks';
  try { alignPeriodGhost(ghost, live); } finally { cal.state.view = before; }
  assert.equal(ghost.scrollTop, 120);
});

test('the week drawn after the swipe keeps the place of the one under the finger (#3886)', async () => {
  const port = (/** @type {number} */ scrollTop, /** @type {number} */ top) => ({
    scrollTop, matches: (/** @type {string} */ s) => s === '.page-scrollport', querySelector: () => null, getBoundingClientRect: () => ({ top }),
  });
  const ghost = port(120, 90);
  const drawn = port(0, 100);
  let swapped = false;
  const body = /** @type {any} */ ({
    querySelector: (/** @type {string} */ sel) => {
      if (sel.startsWith('.period-swipe-ghost')) return swapped || sel.includes(' .page-scrollport') ? null : ghost;
      return drawn;
    },
  });
  const saved = { ...cal.state };
  const { renderView } = calHooks;
  calHooks.renderView = () => { swapped = true; };
  try {
    Object.assign(cal.state, WEEK);
    await stepFromSwipe(body, 1);
  } finally {
    calHooks.renderView = renderView;
    Object.assign(cal.state, saved);
  }
  assert.equal(swapped, true, 'the next week was drawn');
  assert.equal(drawn.scrollTop, 130, 'the same hour stands at the same height');
});
