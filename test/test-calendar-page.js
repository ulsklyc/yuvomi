/**
 * Modul: Die Kalenderseite, wie sie laeuft
 * Zweck: Was ein Tipp, eine Taste, ein Schalter oder ein Ansichtswechsel auf der
 *        gezeichneten Seite tut. Diese Zusagen standen als Regex ueber dem
 *        Quelltext in test/test-calendar.js; hier laeuft die echte `render()`
 *        (test/calendar-harness.js).
 * Ausfuehren: npm run test:calendar-page
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { TODAY, eventRow, withCalendar } from './calendar-harness.js';
import { until } from './overview-harness/stage.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** @typedef {Awaited<ReturnType<typeof import('./calendar-harness.js').renderCalendar>>} Page */

const PHONE = 390;
const DESKTOP = 1280;
/** Breit genug fuer die Seitenleiste (86.25rem). */
const WIDE = 1600;

const SWIM = eventRow(1, `${TODAY}T09:00`, `${TODAY}T10:00`, { title: 'Schwimmen' });
const FAIR = eventRow(2, TODAY, TODAY, { title: 'Messe' });
const BINS = { id: 7, title: 'Tonne raus', status: 'open', priority: 'none', due_date: TODAY, due_time: null };
const PEOPLE = [{ id: 1, display_name: 'Linda Berg' }, { id: 2, display_name: 'Alex Berg' }];

/** Der Tag, fuer den der zuletzt geoeffnete Termin-Dialog anlegt. @param {Page} page */
const newEventDay = (page) => page.doc.querySelector('.modal-panel #modal-start-date')?.getAttribute('value');
/** Schaltet einen Schalter um, wie ein Klick es taete. @param {FakeElement} input @param {boolean} on */
const flip = (input, on) => { input.checked = on; input.dispatchEvent({ type: 'change' }); };
/** @param {Page} page @param {string} view */
const tab = (page, view) => page.at(`#cal-view-tab-${view}`);
/** @param {Page} page */
const label = (page) => page.at('#cal-label').textContent;
/** @param {Page} page */
const arrows = (page) => ['#cal-prev', '#cal-next'].map((sel) => page.at(sel).getAttribute('aria-label'));
/** @param {Page} page @param {string} date */
const cell = (page, date) => page.at(`#month-grid .month-day[data-date="${date}"]`);

// --------------------------------------------------------
// Aufbau
// --------------------------------------------------------

test('the full head stands before the data, inert until they are there; the sidebar reserves its column (R20, R21)', async () => {
  let seen = false;
  await withCalendar({
    view: 'week', width: WIDE, events: [SWIM],
    during: ({ container }) => {
      seen = true;
      const bar = /** @type {FakeElement} */ (container.querySelector('#cal-toolbar'));
      assert.ok(bar.querySelector('#cal-label')?.textContent, 'the period is named before the first answer');
      assert.ok(bar.querySelector('#cal-filters') && bar.querySelector('.cal-toolbar__views'), 'filter and views stand too');
      assert.equal(/** @type {any} */ (bar).inert, true, 'no step runs against a week start nobody knows yet');
      assert.ok(container.querySelector('#calendar-page')?.classList.contains('has-cal-sidebar'));
      assert.equal(container.querySelector('#cal-sidebar')?.hidden, false, 'the empty sidebar holds its width');
      assert.equal(container.querySelector('#cal-body')?.getAttribute('aria-busy'), 'true');
    },
  }, (page) => {
    assert.ok(seen);
    assert.equal(/** @type {any} */ (page.at('#cal-toolbar')).inert, false);
    assert.equal(page.at('#cal-body').hasAttribute('aria-busy'), false);
  });
});

test('the calendar head carries the shell variants of a period head and one module name (#1797)', async () => {
  await withCalendar({ view: 'month', width: DESKTOP }, (page) => {
    const bar = page.at('#cal-toolbar');
    for (const cls of ['page-toolbar', 'page-toolbar--period', 'page-toolbar--period-title', 'page-toolbar--period-as-title']) {
      assert.ok(bar.classList.contains(cls), cls);
    }
    assert.equal(page.container.querySelectorAll('h1').length, 1);
    assert.equal(page.at('h1.page-toolbar__title').textContent, 'calendar.title');
    assert.ok(page.at('#cal-label').classList.contains('page-toolbar__period-title'));
    const manage = page.at('#cal-calendars');
    assert.ok(manage.classList.contains('btn--secondary') && manage.classList.contains('btn--icon'), 'the skin of a head icon');
    assert.equal(manage.querySelector('i')?.dataset.lucide, 'calendar-cog', 'not the month sheet, which read as "today"');
  });
});

test('the same head is not built twice: after the data only a head with other content is new (R22-F)', async () => {
  /** @type {FakeElement | null | undefined} */
  let early;
  const during = (/** @type {{ container: FakeElement }} */ { container }) => { early = container.querySelector('#cal-filters'); };
  await withCalendar({ view: 'month', width: DESKTOP, during }, (page) => {
    assert.ok(early);
    assert.ok(page.at('#cal-filters') === early, 'nothing to say that the first head did not say');
  });
  await withCalendar({ view: 'month', width: DESKTOP, local: [['yuvomi:calendar:layer:birthdays', 'false']], during }, (page) => {
    assert.ok(page.at('#cal-filters') !== early, 'a filter counts: the head is drawn again');
  });
});

test('hidden sources come back for the signed-in user only (#1064)', async () => {
  /** @type {[string, string][]} */
  const local = [['yuvomi:calendar:sources-hidden:3', JSON.stringify([{ key: 'cal:5', name: 'Arbeit', color: null }])]];
  const events = [{ ...SWIM, calendar_ref_id: 5, source_calendar_ref_id: 5, cal_name: 'Arbeit' }, FAIR];
  const drawn = (/** @type {Page} */ page) => ['1', '2'].filter((id) => page.container.querySelector(`#month-grid [data-id="${id}"]`));
  await withCalendar({ view: 'month', width: DESKTOP, user: { id: 3, role: 'member' }, local, events }, (page) => assert.deepEqual(drawn(page), ['2']));
  await withCalendar({ view: 'month', width: DESKTOP, user: { id: 4, role: 'member' }, local, events }, (page) => assert.deepEqual(drawn(page), ['1', '2']));
});

test('without read access to the shift plan nothing asks for it, and its layer has no switch', async () => {
  const shifts = (/** @type {Page} */ page) => page.asked.some((path) => path.startsWith('/schedule/'));
  const layer = async (/** @type {Page} */ page) => { page.at('#cal-filters').click(); return page.doc.querySelector('[data-filter-layer="schedule"]') !== null; };
  await withCalendar({ width: DESKTOP, modules: { schedule: 'read' } }, async (page) => {
    assert.equal(shifts(page), true, 'reach: with access the plan is loaded');
    assert.equal(await layer(page), true);
  });
  await withCalendar({ width: DESKTOP, modules: { schedule: 'none' } }, async (page) => {
    assert.equal(shifts(page), false, 'each load would answer 403');
    assert.equal(await layer(page), false);
  });
  await withCalendar({ width: DESKTOP, modules: { schedule: 'read' }, yuvomi: { isModuleDisabled: (/** @type {string} */ name) => name === 'schedule' } }, async (page) => {
    assert.equal(shifts(page), false, 'a module the household switched off');
    assert.equal(await layer(page), false);
  });
});

// --------------------------------------------------------
// Anlegen
// --------------------------------------------------------

test('every "+" opens the dialog with a day: the button, the empty agenda, the empty day under the month, the time grid, blocks and people', async () => {
  const fab = (/** @type {Page} */ page) => page.at('#fab-new-event').click();
  await withCalendar({ view: 'week', width: PHONE }, async (page) => {
    fab(page);
    assert.equal(newEventDay(page), TODAY);
    page.at('#cal-next').click();
    await page.quiet();
    fab(page);
    assert.equal(newEventDay(page), '2026-09-27', 'the next three days of the same week do not show today');
  });
  await withCalendar({ view: 'week', width: DESKTOP }, (page) => {
    page.state.cursor = '2026-09-27';
    fab(page);
    assert.equal(newEventDay(page), TODAY, 'on the desktop the same week shows today');
  });
  await withCalendar({ view: 'agenda', width: DESKTOP }, async (page) => {
    page.at('#cal-next').click();
    await page.quiet();
    page.at('#agenda-empty-cta').click();
    assert.equal(newEventDay(page), '2026-10-24');
  });
  await withCalendar({ view: 'month', width: PHONE }, async (page) => {
    cell(page, '2026-09-10').click();
    page.at('#month-list-cta').click();
    assert.equal(newEventDay(page), '2026-09-10');
  });
  for (const [view, column] of [['week', '.week-view__col[data-date="2026-09-22"]'], ['day', '#day-col']]) {
    await withCalendar({ view, width: DESKTOP, rect: () => ({ left: 0, top: 0, width: 100, height: 1440 }) }, (page) => {
      page.at(column).dispatchEvent({ type: 'dblclick', clientX: 10, clientY: 600 });
      assert.equal(newEventDay(page), view === 'week' ? '2026-09-22' : TODAY);
      assert.equal(page.doc.querySelector('#modal-start-time')?.getAttribute('value'), '10:00', '600 of 1440 pixels');
    });
  }
  await withCalendar({ view: 'blocks', width: DESKTOP }, (page) => {
    page.at('[data-block-add="2026-09-22"]').click();
    assert.equal(newEventDay(page), '2026-09-22');
    page.at('.cal-block[data-date="2026-09-23"]').dispatchEvent({ type: 'dblclick' });
    assert.equal(newEventDay(page), '2026-09-23', 'a double click on the block');
  });
  await withCalendar({ view: 'people', width: DESKTOP, users: PEOPLE }, (page) => {
    page.at('[data-people-add="2026-09-22"][data-person="2"]').click();
    assert.equal(newEventDay(page), '2026-09-22');
  });
});

// --------------------------------------------------------
// Monat
// --------------------------------------------------------

test('month: on the desktop a click or Enter opens the day, on the phone it selects it', async () => {
  for (const act of [(/** @type {Page} */ page, /** @type {string} */ day) => cell(page, day).click(), (/** @type {Page} */ page, /** @type {string} */ day) => page.press(cell(page, day), 'Enter'), (/** @type {Page} */ page, /** @type {string} */ day) => page.press(cell(page, day), ' ')]) {
    await withCalendar({ view: 'month', width: DESKTOP }, async (page) => {
      act(page, '2026-09-10');
      await page.quiet();
      assert.deepEqual([page.state.view, page.state.cursor], ['day', '2026-09-10']);
      assert.ok(page.container.querySelector('.day-view'));
    });
    await withCalendar({ view: 'month', width: PHONE }, async (page) => {
      act(page, '2026-09-10');
      await page.quiet();
      assert.deepEqual([page.state.view, page.state.cursor], ['month', '2026-09-10'], 'the tap jumps into the day again');
    });
  }
});

test('phone month: a tap moves selection and tab stop, keeps the cells and the focus, and is announced (PR 1460)', async () => {
  await withCalendar({ view: 'month', width: PHONE, events: [eventRow(4, '2026-09-10T09:00', '2026-09-10T10:00')] }, async (page) => {
    const live = page.at('#cal-live');
    assert.equal(live.getAttribute('aria-live'), 'polite');
    assert.equal(page.at('#cal-body').contains(live), false, 'a region that is born with its content says nothing');
    assert.equal(live.textContent, '', 'drawing alone does not talk');
    const chosen = cell(page, '2026-09-10');
    const before = page.doc.activeElement;
    chosen.click();
    await page.quiet();
    assert.ok(cell(page, '2026-09-10') === chosen, 'the grid is not drawn again under the finger');
    assert.ok(page.doc.activeElement === before, 'a tap does not move the focus');
    for (const el of page.container.querySelectorAll('#month-grid .month-day')) {
      assert.deepEqual([el.getAttribute('aria-selected'), el.tabIndex, el.hasAttribute('aria-pressed')], el === chosen ? ['true', 0, false] : ['false', -1, false], el.dataset.date);
    }
    assert.match(live.textContent, /calendar\.monthDayEntries\{"count":1\}/);
    assert.equal(page.container.querySelectorAll('#month-list-rows [data-id="4"]').length, 1, 'the list below shows the chosen day');
    live.textContent = '';
    page.at('#month-titles-toggle').click();
    await page.quiet();
    assert.equal(live.textContent, '', 'drawing the view again (filter, titles) does not announce');
  });
});

test('phone month: a day of the neighbour month turns the page and is chosen there; the keyboard keeps its cell', async () => {
  await withCalendar({ view: 'month', width: PHONE }, async (page) => {
    page.press(cell(page, '2026-10-02'), 'Enter');
    await page.quiet();
    assert.deepEqual([page.state.view, page.state.cursor], ['month', '2026-10-02']);
    assert.match(label(page), /Oktober/);
    assert.ok(page.doc.activeElement === cell(page, '2026-10-02'), 'the keyboard keeps its cell');
  });
});

test('phone month: the title switch and the collapse button live at the month, not in the filter sheet', async () => {
  await withCalendar({ view: 'month', width: PHONE }, async (page) => {
    page.at('#cal-filters').click();
    assert.ok(page.doc.querySelector('.modal-panel [data-filter-layer]'), 'reach: the sheet is open');
    assert.equal(page.doc.querySelector('.modal-panel [data-filter-month-titles]'), null);
    assert.equal(page.doc.querySelector('.modal-panel')?.textContent.includes('calendar.toggleMonthTitles'), false);
    page.at('#month-titles-toggle').click();
    await page.quiet();
    assert.equal(page.at('#month-titles-toggle').getAttribute('aria-pressed'), 'true');
    assert.ok(page.at('.month-view').classList.contains('month-view--titles'));
    const { MONTH_TITLES_KEY } = await import('../public/pages/calendar/constants.ts');
    assert.equal(globalThis.localStorage.getItem(MONTH_TITLES_KEY), 'true', 'the device keeps the choice');
  });
});

test('phone month: a cell that cannot show everything says only "+N", the desktop names the rest', async () => {
  const many = [1, 2, 3, 4].map((id) => eventRow(id, `${TODAY}T0${id}:00`, `${TODAY}T0${id}:30`));
  // Every cell is 60px high; every chip ends below it but the first.
  const rect = (/** @type {FakeElement} */ el) => {
    if (el.classList.contains('month-day')) return { left: 0, top: 0, width: 50, height: 60 };
    if (el.classList.contains('month-day__more')) return { left: 0, top: 0, width: 50, height: 14 };
    const at = el.classList.contains('month-day__event') ? el.parentElement?.querySelectorAll('.month-day__event').indexOf(el) ?? -1 : -1;
    return at < 0 ? null : { left: 0, top: 20 + at * 20, width: 50, height: 18 };
  };
  const computed = () => ({ paddingBottom: '0px' });
  for (const [width, wanted] of /** @type {[number, string][]} */ ([[PHONE, '+3'], [DESKTOP, 'calendar.moreEvents{"count":3}']])) {
    await withCalendar({ view: 'month', width, events: many, rect, computed }, async (page) => {
      page.resized();
      await page.quiet();
      const more = cell(page, TODAY).querySelector('.month-day__more');
      assert.deepEqual([more?.hidden, more?.textContent], [false, wanted]);
    });
  }
});

test('phone month: another day draws the list below anew, under the head of the agenda and back at the top (R19, R22-F)', async () => {
  await withCalendar({ view: 'month', width: PHONE }, async (page) => {
    const rows = page.at('#month-list-rows');
    assert.equal(page.at('#month-open-day .agenda-day__date').textContent, 'common.today', 'the head of the list speaks as the agenda does (R19)');
    rows.scrollTop = 40;
    cell(page, '2026-09-10').click();
    assert.equal(rows.scrollTop, 0);
    assert.equal(page.at('#month-open-day .agenda-day__date').textContent, 'Donnerstag, 10. September', 'any other day in words too');
  });
});

test('phone month: a list just built is not scrolled to its top, which would force a layout while the page is built (R22-F)', async () => {
  const { FakeElement: Element } = await import('./fake-dom.js');
  /** @type {any[]} */
  const written = [];
  Object.defineProperty(Element.prototype, 'scrollTop', {
    configurable: true,
    get() { return 0; },
    set() { written.push(this); },
  });
  try {
    await withCalendar({ view: 'month', width: PHONE }, (page) => {
      const rows = page.at('#month-list-rows');
      const writes = () => written.filter((el) => el === rows).length;
      assert.equal(writes(), 1, 'only the element itself starts at 0');
      cell(page, '2026-09-10').click();
      assert.equal(writes(), 2, 'reach: another day in the same list goes back to the top');
    });
  } finally {
    delete (/** @type {any} */ (Element.prototype).scrollTop);
  }
});

test('phone month: one drag of the finger folds or opens the grid at most once, and only on purpose (#3576)', async () => {
  await withCalendar({ view: 'month', width: PHONE }, async (page) => {
    const rows = page.at('#month-list-rows');
    const collapsed = () => page.at('.month-view').classList.contains('month-view--collapsed');
    Object.defineProperties(rows, { scrollHeight: { value: 2000 }, clientHeight: { value: 300 } });
    page.calState._monthListQuietUntil = 0;
    const touch = (/** @type {string} */ type, /** @type {number} */ y, x = 100) => {
      const at = [{ clientX: x, clientY: y }];
      rows.dispatchEvent({ type, touches: type === 'touchend' ? [] : at, changedTouches: at });
    };
    const scroll = (/** @type {number} */ top) => { page.calState._monthListQuietUntil = 0; rows.scrollTop = top; rows.dispatchEvent({ type: 'scroll' }); };

    touch('touchstart', 600); touch('touchmove', 570); scroll(24);
    assert.equal(collapsed(), false, 'a nudge of 30px leaves the month');
    touch('touchmove', 540); scroll(60);
    assert.equal(collapsed(), true, 'a drag up folds it to the week');
    touch('touchmove', 700); scroll(0); touch('touchend', 700);
    assert.equal(collapsed(), true, 'the same finger going back does not open it again');

    scroll(200);
    touch('touchstart', 400); touch('touchmove', 700); scroll(0); touch('touchend', 700); scroll(0);
    assert.equal(collapsed(), true, 'reading back to the first event does not open it');
    touch('touchstart', 400); touch('touchmove', 460, 300); touch('touchend', 460, 300);
    assert.equal(collapsed(), true, 'a sideways drag does not open it');
    touch('touchstart', 400); touch('touchend', 460);
    assert.equal(collapsed(), false, 'a pull at the top opens it, also one too quick for a move');

    rows.dispatchEvent({ type: 'wheel' }); scroll(20); scroll(40);
    assert.equal(collapsed(), true, 'the wheel folds by scrolling as before');

    page.at('#month-collapse').click();
    touch('touchstart', 600); touch('touchmove', 500); touch('touchend', 500);
    assert.equal(collapsed(), false, 'reach: opened by the button halfway down the list, a drag leaves it open');
    cell(page, '2026-09-10').click();
    touch('touchstart', 600); touch('touchmove', 600, 120); touch('touchmove', 520, 140); touch('touchend', 520, 140);
    assert.equal(collapsed(), false, 'a finger that is paging does not fold it');
    touch('touchstart', 600); touch('touchmove', 580); touch('touchmove', 575, 130); touch('touchmove', 500); touch('touchend', 500);
    assert.equal(collapsed(), true, 'on another day the list starts at its top, so a drag folds again');
  });
});

// --------------------------------------------------------
// Zeitraum
// --------------------------------------------------------

test('paging a month lands on today where the month holds it, else on the first', async () => {
  /** @type {number[]} */
  const slides = [];
  const globals = { __motionStub: (/** @type {string} */ name, /** @type {FakeElement} */ host, /** @type {any} */ opts) => { if (name === 'swapContent' && host?.id === 'cal-body') slides.push(opts?.direction); } };
  await withCalendar({ view: 'month', width: DESKTOP, globals }, async (page) => {
    const step = async (/** @type {string} */ sel) => { page.at(sel).click(); await page.quiet(); return page.state.cursor; };
    assert.equal(await step('#cal-next'), '2026-10-01');
    assert.match(label(page), /Oktober 2026/);
    assert.equal(await step('#cal-prev'), TODAY);
    assert.deepEqual(slides, [1, -1], 'the new period comes from the side one pages to (R16)');
    page.state.cursor = '2026-01-31';
    assert.equal(await step('#cal-next'), '2026-02-01', 'not March, as setMonth() would count from the 31st');
  });
});

test('the arrows step as far as the view shows and are named after it; the collapsed phone month goes by weeks', async () => {
  await withCalendar({ view: 'month', width: PHONE }, async (page) => {
    assert.deepEqual(arrows(page), ['calendar.prevMonth', 'calendar.nextMonth']);
    page.at('#month-collapse').click();
    assert.deepEqual(arrows(page), ['calendar.prevWeek', 'calendar.nextWeek'], 'collapsing renames them');
    page.at('#cal-next').click();
    await page.quiet();
    assert.equal(page.state.cursor, '2026-10-01');
    assert.match(page.at('#cal-live').textContent, /2026-10-01/, 'another day is chosen: say so');
  });
  for (const [width, view, names, next] of /** @type {[number, string, string[], string][]} */ ([
    [DESKTOP, 'week', ['calendar.prevWeek', 'calendar.nextWeek'], '2026-10-01'],
    [PHONE, 'week', ['calendar.prevDays{"count":3}', 'calendar.nextDays{"count":3}'], '2026-09-27'],
    [DESKTOP, 'day', ['calendar.prevDay', 'calendar.nextDay'], '2026-09-25'],
    [DESKTOP, 'agenda', ['calendar.prevDays{"count":30}', 'calendar.nextDays{"count":30}'], '2026-10-24'],
  ])) {
    await withCalendar({ view: 'month', width }, async (page) => {
      tab(page, view).click();
      await page.quiet();
      assert.deepEqual(arrows(page), names, `${view}: a change of view renames the arrows`);
      page.at('#cal-next').click();
      await page.quiet();
      assert.equal(page.state.cursor, next, view);
    });
  }
});

test('the agenda names the span it loads, the week the number of its own row', async () => {
  await withCalendar({ view: 'agenda', width: DESKTOP }, (page) => {
    assert.equal(label(page), `calendar.dayRangeLabel{"from":"${TODAY}","to":"2026-10-24"}`);
    assert.ok(page.asked.includes(`/calendar/holidays?from=${TODAY}&to=2026-10-24`), 'the span on the label is the one loaded');
  });
  // A Sunday as start of the week: 2027-01-03 opens the row of ISO week 1, the day itself is still in week 53.
  await withCalendar({ view: 'week', width: DESKTOP, now: '2027-01-03T10:00:00', preferences: { week_start: 'sunday' } }, (page) => {
    assert.equal(page.state.weekStart, 0, 'reach');
    assert.match(label(page), /"week":1,/);
  });
});

test('a label that does not fit takes the shorter form at every change (R21 S7)', async () => {
  // 8px a character in a box of 340px: the month fits, the span of the agenda only without its year.
  const rect = (/** @type {FakeElement} */ el) => (el.id === 'cal-label' ? { left: 0, top: 0, width: 340, height: 20, scrollWidth: el.textContent.length * 8 } : null);
  const globals = { __formatDayMonth: (/** @type {string} */ d) => String(d).slice(5) };
  await withCalendar({ view: 'month', width: DESKTOP, rect, globals }, async (page) => {
    tab(page, 'agenda').click();
    await page.quiet();
    assert.equal(label(page), 'calendar.dayRangeLabel{"from":"09-24","to":"10-24"}');
  });
});

// --------------------------------------------------------
// Woche und Tag
// --------------------------------------------------------

const SHIFT = {
  key: '1:2026-09-24', date_key: TODAY, user_id: 1, user_name: 'Linda Berg', kind: 'shift',
  shift_type: { id: 1, name: 'Spaet', short_code: 'S', color: '#8E44AD', start_time: '14:00', end_time: '22:00' },
};

test('week and day: Enter and Space open the event, the task and, from the head, the day', async () => {
  for (const view of ['week', 'day']) {
    for (const key of ['Enter', ' ']) {
      await withCalendar({ view, width: DESKTOP, events: [SWIM, FAIR], tasks: [BINS] }, async (page) => {
        page.press(page.at('#cal-body [data-id="1"]'), key);
        page.press(page.at('.allday-row [data-id="2"]'), key);
        assert.deepEqual(page.details.map((d) => d.title), ['Schwimmen', 'Messe'], `${view} ${key}`);
        page.press(page.at('.allday-row .cal-task-chip'), key);
        await until(() => page.asked.includes('/tasks/7'), `${view} ${key}: the task to open`);
        page.press(page.at('#cal-body [data-id="1"]'), 'x');
        assert.equal(page.details.length, 2, 'any other key does nothing');
      });
    }
  }
  await withCalendar({ view: 'week', width: DESKTOP, events: [SWIM] }, async (page) => {
    page.press(page.at(`.week-view__day-header[data-date="${TODAY}"]`), 'Enter');
    await page.quiet();
    assert.deepEqual([page.state.view, page.state.cursor], ['day', TODAY]);
    assert.ok(page.doc.activeElement === page.at('.day-view [data-id="1"]'), 'the focus goes along, to the first entry');
  });
});

test('week and day: Enter on a shift opens its details, as a click does', async () => {
  for (const view of ['week', 'day']) {
    await withCalendar({ view, width: DESKTOP, modules: { schedule: 'read' }, answers: { '/schedule/entries': { data: { entries: [SHIFT] } } } }, (page) => {
      const block = page.at('[data-action="view-schedule-entry"]');
      block.click();
      page.press(block, 'Enter');
      const shown = page.details.length + page.opened.length;
      assert.equal(shown, 2, `${view}: ${shown}`);
    });
  }
});

test('week and day share the hours of the time axis: full hours, without ":00" on a 12-hour clock', async () => {
  const clock = (/** @type {string} */ time) => { const h = Number(String(time).slice(0, 2)); return `${h % 12 || 12}:${String(time).slice(3, 5)} ${h < 12 ? 'AM' : 'PM'}`; };
  for (const [view, axis] of [['week', '.week-view__times'], ['day', '.day-view__times']]) {
    for (const [globals, wanted] of /** @type {[Record<string, unknown>, string][]} */ ([[{ __formatTime: clock }, '8 AM'], [{}, '08:00']])) {
      await withCalendar({ view, width: DESKTOP, globals }, (page) => {
        const text = page.at(axis).children.map((el) => el.textContent.trim());
        assert.ok(text.includes(wanted), `${view}: ${text}`);
        if (wanted === '8 AM') assert.ok(text.every((t) => !t.includes(':00')), `${view}: ${text}`);
      });
    }
  }
});

test('phone week: all-day entries are one line plus "+n", which opens and closes the row (Critique 2026-10-16)', async () => {
  const two = [FAIR, eventRow(3, TODAY, TODAY, { title: 'Ferien' })];
  const toggles = (/** @type {Page} */ page) => page.container.querySelectorAll('[data-allday-toggle]');
  await withCalendar({ view: 'week', width: PHONE, events: two }, async (page) => {
    const row = page.at('.allday-row');
    const more = page.at('.allday-cell .allday-more');
    assert.deepEqual([more.tagName, more.textContent, more.getAttribute('aria-label')], ['BUTTON', '+1', 'calendar.moreEvents{"count":1}']);
    assert.equal(toggles(page).length, 2, 'the caption opens the row too');
    const state = () => [row.classList.contains('is-expanded'), ...toggles(page).map((b) => b.getAttribute('aria-expanded'))];
    assert.deepEqual(state(), [false, 'false', 'false']);
    more.click();
    assert.deepEqual(state(), [true, 'true', 'true']);
    assert.ok(page.doc.activeElement === page.at('.calendar-all-day-label--toggle'), 'the "+n" goes, the focus stays in the row');
    page.at('#cal-next').click();
    await page.quiet();
    page.at('#cal-prev').click();
    await page.quiet();
    assert.ok(page.at('.allday-row').classList.contains('is-expanded'), 'the choice holds for the session');
    page.at('.calendar-all-day-label--toggle').click();
    assert.equal(page.at('.allday-row').classList.contains('is-expanded'), false);
  });
  await withCalendar({ view: 'week', width: PHONE, events: [FAIR] }, (page) => assert.equal(toggles(page).length, 0, 'one entry needs no fold'));
  await withCalendar({ view: 'week', width: DESKTOP, events: two }, (page) => assert.equal(toggles(page).length, 0, 'the desktop has the room'));
  const bands = [eventRow(5, TODAY, '2026-09-25'), eventRow(6, TODAY, '2026-09-25')];
  await withCalendar({ view: 'week', width: PHONE, events: bands }, (page) => {
    assert.ok(toggles(page).length > 0, 'two bands of several days fold as well');
    const drawn = page.container.querySelectorAll('.allday-row [data-id]');
    assert.deepEqual([drawn.length, drawn.every((el) => el.closest('.allday-cell'))], [4, true], 'folded they are an entry of each day');
  });
});

test('phone week: opening and closing the row draws bands and markers as a fresh page does (#4098)', async () => {
  const events = [eventRow(5, TODAY, '2026-09-25'), eventRow(6, TODAY, '2026-09-25', { is_marker: 1 })];
  await withCalendar({ view: 'week', width: PHONE, events }, (page) => {
    const drawn = () => page.container.querySelectorAll('.allday-row [data-id]').map((el) => Boolean(el.closest('.allday-cell')));
    const lanes = () => page.at('.allday-row').style.gridTemplateRows;
    assert.deepEqual(drawn(), [true, true, true, true], 'folded: an entry of each day');
    page.at('.calendar-all-day-label--toggle').click();
    assert.deepEqual([drawn(), lanes()], [[false, false], 'repeat(3,auto)'], 'open: one band each');
    assert.ok(page.doc.activeElement === page.at('.calendar-all-day-label--toggle'), 'the focus stays in the row');
    page.at('.calendar-all-day-label--toggle').click();
    assert.deepEqual([drawn(), lanes()], [[true, true, true, true], 'repeat(1,auto)'], 'folded again: no lane stays behind');
    assert.ok(page.doc.activeElement === page.at('.calendar-all-day-label--toggle'));
  });
});

test('the band under the pointer is the hour a double click creates, and only for a real pointer (R22 D20)', async () => {
  const rect = () => ({ left: 0, top: 0, width: 100, height: 1440 });
  const move = async (/** @type {Page} */ page, /** @type {Record<string, unknown>} */ over = {}) => {
    page.at('#day-col').dispatchEvent({ type: 'pointermove', clientX: 10, clientY: 615, pointerType: 'mouse', ...over });
    await page.quiet();
    return page.container.querySelectorAll('.cal-hover-slot');
  };
  await withCalendar({ view: 'day', width: DESKTOP, rect }, async (page) => {
    const [band, ...rest] = await move(page);
    assert.equal(rest.length, 0);
    page.at('#day-col').dispatchEvent({ type: 'dblclick', clientX: 10, clientY: 615 });
    const time = page.doc.querySelector('#modal-start-time')?.getAttribute('value') ?? '';
    const [h, m] = time.split(':').map(Number);
    assert.equal(band.style.top, page.calendar.hourOffset(h * 60 + m), `the band stands at ${time}`);
    assert.equal(band.style.height, page.calendar.hourOffset(60), 'one hour high');
    assert.ok(band.parentElement === page.at('#day-col'));
    page.at('#day-col').dispatchEvent({ type: 'pointerleave' });
    assert.equal(page.container.querySelectorAll('.cal-hover-slot').length, 0);
    assert.equal((await move(page, { pointerType: 'touch' })).length, 0, 'a finger does not hover');
  });
  await withCalendar({ view: 'day', width: DESKTOP, rect, media: { pointer: 'coarse', hover: 'none' } }, async (page) => {
    assert.equal((await move(page)).length, 0);
  });
});

test('every block of an event carries the same glyphs: its icon and one mark of the series', async () => {
  const series = { recurrence_rule: 'FREQ=DAILY', icon: 'dumbbell' };
  const events = [{ ...SWIM, ...series }, { ...FAIR, ...series }, { ...SWIM, id: 3 }];
  const glyphs = (/** @type {FakeElement} */ el) => el.querySelectorAll('i').map((i) => i.dataset.lucide).filter((name) => ['dumbbell', 'repeat'].includes(String(name)));
  let seen = 0;
  for (const [view, width] of /** @type {[string, number][]} */ ([['month', DESKTOP], ['month', PHONE], ['week', DESKTOP], ['day', DESKTOP], ['agenda', DESKTOP], ['agenda', PHONE], ['blocks', DESKTOP], ['people', DESKTOP]])) {
    await withCalendar({ view, width, events, users: PEOPLE }, (page) => {
      for (const el of page.container.querySelectorAll('#cal-body [data-id]')) {
        if (el.parentElement?.closest('[data-id]')) continue;
        // The dots of the phone month have no room for a glyph.
        if (view === 'month' && width === PHONE && el.closest('#month-grid')) continue;
        seen += 1;
        assert.deepEqual(glyphs(el), el.dataset.id === '3' ? [] : ['dumbbell', 'repeat'], `${view} ${width}: ${el.outerHTML}`);
      }
    });
  }
  assert.ok(seen >= 12, `only ${seen} blocks seen`);
});

test('the day view alone is the container of its side column, the agenda alone the one of list and detail', async () => {
  await withCalendar({ view: 'month', width: DESKTOP }, async (page) => {
    for (const view of ['week', 'day', 'agenda', 'month']) {
      if (view !== page.state.view) tab(page, view).click();
      await page.quiet();
      const has = (/** @type {string} */ cls) => page.at('#calendar-page').classList.contains(cls);
      assert.deepEqual([has('app-page--columns'), has('app-page--list-detail')], [view === 'day', view === 'agenda'], view);
    }
  });
});

// --------------------------------------------------------
// Kopf und Ansichtswahl
// --------------------------------------------------------

test('a change of view slides along the bar, and the new view is drawn inside the exchange (R19)', async () => {
  /** @type {any[]} */
  const swaps = [];
  await withCalendar({
    view: 'month', width: DESKTOP,
    globals: { __motionStub: (/** @type {string} */ name, /** @type {FakeElement} */ host, /** @type {any} */ opts) => { if (name === 'swapRegion') swaps.push([host.id, opts?.direction, host.querySelector('.month-view') !== null]); } },
  }, async (page) => {
    tab(page, 'week').click();
    await page.quiet();
    tab(page, 'month').click();
    await page.quiet();
    assert.deepEqual(swaps, [['cal-body', 1, true], ['cal-body', -1, false]], 'to the right from the right, back from the left - and the old view still stands');
    assert.match(label(page), /September/, 'the label goes along');
  });
});

test('the trigger of the view menu takes name and word of the new view, its glyph stays (D1)', async () => {
  await withCalendar({ view: 'month', width: DESKTOP }, async (page) => {
    const trigger = page.at('#cal-views-menu');
    const glyph = trigger.querySelector('i');
    const read = () => [trigger.getAttribute('aria-label'), trigger.getAttribute('title'), trigger.dataset.view, trigger.querySelector('.cal-toolbar__view-menu-label')?.textContent];
    const before = read();
    tab(page, 'week').click();
    await page.quiet();
    assert.equal(page.at('#cal-views-menu'), trigger, 'the head is not drawn again for it');
    const after = read();
    assert.equal(after[2], 'week');
    for (const at of [0, 1, 3]) assert.notEqual(after[at], before[at]);
    assert.ok(after[0]?.includes(String(after[3])), `the name contains the word: ${after}`);
    assert.equal(trigger.querySelector('i'), glyph);
  });
});

test('the docked phone head names the place; for a screen reader the <h1> does (R22 D20)', async () => {
  await withCalendar({ view: 'week', width: PHONE }, (page) => {
    const place = page.at('.cal-toolbar__stepper').firstElementChild;
    assert.ok(place?.classList.contains('cal-toolbar__place'));
    assert.deepEqual([place?.textContent, place?.getAttribute('aria-hidden')], ['calendar.title', 'true']);
  });
});

/** Tippt in das Suchfeld und wartet die Antwort ab. @param {Page} page @param {string} text */
const search = async (page, text) => {
  const input = page.at('#cal-search-input');
  input.focus();
  input.value = text;
  input.dispatchEvent({ type: 'input' });
  await until(() => page.calState.searchActive === (text !== ''), 'the search');
  await page.quiet();
  return input;
};
const FOUND = { '/calendar/search': { data: [SWIM], total: 1 } };

const railStands = (/** @type {Page} */ page) => [page.at('#calendar-page').classList.contains('has-cal-sidebar'), !page.at('#cal-sidebar').hidden];
const filterCountOf = (/** @type {Page} */ page) => Number(/"count":(\d+)/.exec(String(page.at('#cal-filters').getAttribute('aria-label')))?.[1] ?? 0);

test('a search takes the sidebar away and its end brings it back; the filter button counts what the sidebar no longer shows', async () => {
  await withCalendar({ view: 'week', width: WIDE, answers: FOUND }, async (page) => {
    page.state.assignedToMe = true;
    page.resized(); // the first report of the observer changes nothing
    assert.deepEqual([railStands(page), filterCountOf(page)], [[true, true], 0]);
    const input = await search(page, 'schwimmen');
    assert.deepEqual([railStands(page), filterCountOf(page)], [[false, false], 1]);
    assert.ok(page.container.querySelector('#cal-body [data-id="1"]'), 'reach: the results stand');
    page.resized();
    assert.ok(page.at('#cal-search-input') === input, 'a field built anew would drop the cursor and an open composition');
    assert.ok(page.doc.activeElement === input);
    assert.equal(filterCountOf(page), 1);
    await search(page, '');
    assert.deepEqual([railStands(page), filterCountOf(page)], [[true, true], 0]);
  });
});

test('a filter changed during a search ends it: the calendar never stands under a term it does not answer', async () => {
  for (const width of [WIDE, DESKTOP, PHONE]) {
    await withCalendar({ view: 'month', width, answers: FOUND }, async (page) => {
      page.state.assignedToMe = true;
      await search(page, 'schwimmen');
      flip(/** @type {FakeElement} */ (openFilters(page).querySelector('[data-filter-layer="birthdays"]')), false);
      await page.quiet();
      assert.ok(page.container.querySelector('#month-grid'), 'reach: the calendar is drawn');
      assert.deepEqual([page.calState.searchActive, page.at('#cal-search-input').value], [false, ''], String(width));
      assert.equal(page.at('.page-search').classList.contains('is-filled'), false);
      assert.equal(page.state.layerBirthdays, false);
      assert.equal(filterCountOf(page), width === WIDE ? 1 : 2, 'beside the sidebar only what the sheet alone holds');
    });
  }
});

test('what one does to the calendar ends a search: a reset, a save, a change to the calendars', async () => {
  /** @type {Record<string, (page: Page) => Promise<void>>} */
  const steps = {
    reset: async (page) => {
      const reset = openFilters(page).querySelectorAll('button').find((el) => el.textContent.includes('common.filtersResetDefault'));
      assert.ok(reset);
      reset.click();
    },
    save: async (page) => {
      page.at('.page-fab, #fab-new-event').click();
      await until(() => page.doc.querySelector('#modal-title') !== null, 'the form');
      page.opened.at(-1).onSave(page.doc.querySelector('.modal-panel'));
      /** @type {FakeElement} */ (page.doc.querySelector('#modal-title')).value = 'Zahnarzt';
      /** @type {FakeElement} */ (page.doc.querySelector('#modal-save')).click();
      await until(() => page.asked.some((path) => path.startsWith('POST /calendar')), 'the save');
    },
    calendars: async (page) => {
      page.at('#cal-calendars').click();
      await page.quiet();
      /** @type {FakeElement} */ (page.doc.querySelector('.cal-calendar-manager [data-action="calendar-move-down"]')).click();
    },
  };
  for (const [name, step] of Object.entries(steps)) {
    await withCalendar({ view: 'month', width: DESKTOP, calendars: LOCAL, answers: FOUND, globals: { __rruleValues: { valid_until: true, recurrence_rule: null } } }, async (page) => {
      await search(page, 'schwimmen');
      await step(page);
      await page.quiet();
      assert.deepEqual([page.calState.searchActive, page.at('#cal-search-input').value], [false, ''], name);
      assert.ok(page.container.querySelector('#month-grid'), name);
    });
  }
});

test('a drawing that comes late leaves a running search alone; its end draws the calendar', async () => {
  for (const width of [WIDE, PHONE]) {
    await withCalendar({ view: 'month', width, answers: FOUND }, async (page) => {
      const input = await search(page, 'schwimmen');
      input.value = 'schwimmen geh';
      page.calHooks.renderView();
      assert.deepEqual([page.calState.searchActive, input.value], [true, 'schwimmen geh'], 'typed text is never taken away');
      assert.ok(page.container.querySelector('#cal-body [data-id="1"]'), 'the results stay');
      assert.ok(!page.container.querySelector('#month-grid'));
      await search(page, '');
      assert.ok(page.container.querySelector('#month-grid'));
    });
  }
});

test('leaving the calendar during a search and coming back opens the calendar, not the search', async () => {
  const { render } = await import('../public/pages/calendar/index.ts');
  for (const width of [WIDE, PHONE]) {
    await withCalendar({ view: 'month', width, answers: FOUND }, async (page) => {
      await search(page, 'schwimmen');
      page.container.replaceChildren();
      await render(/** @type {any} */ (page.container), { user: /** @type {any} */ ({ id: 1, role: 'member' }) });
      await page.quiet();
      assert.ok(page.container.querySelector('#month-grid'), String(width));
      assert.deepEqual([page.calState.searchActive, page.at('#cal-search-input').value], [false, '']);
      assert.deepEqual(railStands(page), [true, true]);
    });
  }
});

test('the sidebar comes back after a search over a period that failed to load', async () => {
  await withCalendar({ view: 'week', width: WIDE, answers: FOUND }, async (page) => {
    page.state.loadError = Object.assign(new Error('down'), { status: 503 });
    await search(page, 'schwimmen');
    assert.deepEqual(railStands(page), [false, false]);
    await search(page, '');
    assert.ok(page.container.querySelector('#cal-body .empty-state, #cal-body .load-error'), 'reach: the error stands');
    assert.deepEqual(railStands(page), [true, true]);
  });
});

// --------------------------------------------------------
// Seitenleiste und Filterblatt
// --------------------------------------------------------

test('the sidebar: a mini month except beside the month, "up next" except beside the agenda (R20, R21)', async () => {
  await withCalendar({ view: 'month', width: WIDE, events: [SWIM] }, async (page) => {
    for (const view of ['month', 'week', 'day', 'agenda']) {
      if (view !== page.state.view) tab(page, view).click();
      await page.quiet();
      const side = page.at('#cal-sidebar');
      assert.equal(side.hidden, false, `${view}: the column stays, nothing jumps`);
      assert.deepEqual([side.querySelector('.cal-mini') !== null, side.querySelector('.cal-upnext') !== null], [view !== 'month', view !== 'agenda'], view);
    }
  });
  // The agenda asks for nothing it does not show.
  const span = (/** @type {Page} */ page) => page.asked.filter((path) => path.startsWith('/calendar?')).length;
  const agenda = await withCalendar({ view: 'agenda', width: WIDE }, span);
  const week = await withCalendar({ view: 'week', width: WIDE }, span);
  assert.deepEqual([agenda, week], [1, 2], 'the week loads "up next" with a request of its own');
});

test('a day of the mini month moves the view there', async () => {
  await withCalendar({ view: 'week', width: WIDE }, async (page) => {
    page.at('#cal-sidebar [data-mini-date="2026-09-10"]').click();
    await page.quiet();
    assert.deepEqual([page.state.view, page.state.cursor], ['week', '2026-09-10']);
    assert.ok(page.container.querySelector('.week-view__col[data-date="2026-09-10"]'));
  });
});

const LOCAL = [{ id: 3, name: 'Familie', color: '#C2185B' }, { id: 9, name: 'Arbeit', color: '#336699' }];

test('switches and chips filter the view, in the sidebar and in the sheet alike', async () => {
  const events = [{ ...SWIM, local_calendar_id: 3, assigned_users: [PEOPLE[0]] }, { ...FAIR, local_calendar_id: 9, assigned_users: [PEOPLE[1]] }];
  const shown = (/** @type {Page} */ page) => ['1', '2'].filter((id) => page.container.querySelector(`#month-grid [data-id="${id}"]`));
  for (const width of [WIDE, DESKTOP]) {
    await withCalendar({ view: 'month', width, users: PEOPLE, calendars: LOCAL, events }, async (page) => {
      const side = width === WIDE ? page.at('#cal-sidebar') : openFilters(page);
      const on = (/** @type {string} */ sel) => /** @type {FakeElement} */ (side.querySelector(sel));
      assert.deepEqual(shown(page), ['1', '2']);
      flip(on('[data-filter-source="local:9"]'), false);
      await page.quiet();
      assert.deepEqual(shown(page), ['1']);
      flip(on('[data-filter-source="local:9"]'), true);
      await page.quiet();
      on('[data-filter="person"][data-value="2"]').click();
      await page.quiet();
      assert.deepEqual(shown(page), ['2']);
      assert.equal(on('[data-filter="person"][data-value="2"]').getAttribute('aria-pressed'), 'true');
      on('[data-filter="person"][data-value="2"]').click();
      await page.quiet();
      flip(on('[data-filter-mine]'), true);
      await page.quiet();
      assert.deepEqual(shown(page), ['1'], 'assigned to me');
    });
  }
});

test('the drop zone of the event form has one line for the pointer and one for the finger (Critique R21)', async () => {
  await withCalendar({ view: 'month', width: DESKTOP }, async (page) => {
    page.at('.page-fab, #fab-new-event').click();
    await until(() => page.doc.querySelector('#modal-title') !== null, 'the form');
    const title = /** @type {FakeElement} */ (page.doc.querySelector('.modal-panel .document-dropzone__title'));
    assert.deepEqual(title.children.map((el) => [el.className, el.textContent]), [
      ['u-pointer-only', 'documents.dropzoneTitle'], ['u-touch-only', 'documents.dropzoneTitleTouch'],
    ]);
  });
});

test('managing calendars is a list of rows; a row and "+" open a sheet with the one colour picker over it (R24 E6)', async () => {
  const { dialogInitialFocus } = await import(/** @type {any} */ ('/components/modal/index.ts'));
  let over = 0;
  await withCalendar({
    view: 'month', width: DESKTOP, calendars: LOCAL,
    globals: { __askOverModal: (/** @type {() => unknown} */ ask) => { over += 1; ask(); return null; } },
  }, async (page) => {
    for (const [sel, edit] of /** @type {[string, boolean][]} */ ([['.cal-calendar-row[data-calendar-id="9"] .js-calendar-edit', true], ['.js-calendar-add', false]])) {
      page.at('#cal-calendars').click();
      await page.quiet();
      const manager = /** @type {FakeElement} */ (page.doc.querySelector('.modal-panel .cal-calendar-manager'));
      assert.equal(manager.querySelectorAll('.cal-calendar-row').length, 2);
      assert.equal(manager.querySelectorAll('input, .btn--primary').length, 0, 'no form in the rows, nothing shouts');
      assert.ok(manager.querySelector('.js-calendar-add')?.classList.contains('btn--sm'));
      assert.equal(manager.querySelector('a')?.getAttribute('href'), '/settings/modules/calendar', 'the way to subscriptions and sync');
      over = 0;
      /** @type {FakeElement} */ (manager.querySelector(sel)).click();
      await page.quiet();
      assert.equal(over, 1, 'the sheet lies over the manager and gives it back');
      const sheet = page.opened.at(-1);
      assert.equal(sheet.initialFocus, dialogInitialFocus(edit));
      assert.notEqual(dialogInitialFocus(true), dialogInitialFocus(false), 'reach');
      const panel = /** @type {FakeElement} */ (page.doc.querySelector('.modal-panel'));
      assert.equal(panel.querySelector('#local-calendar-name')?.getAttribute('value'), edit ? 'Arbeit' : '');
      const colour = panel.querySelector('#local-calendar-color')?.closest('[data-color-picker]');
      assert.ok(colour?.querySelector('[role="radiogroup"]'), 'the colour comes from the one picker, swatches first');
    }
  });
});

/** Oeffnet das Filterblatt und liefert seine Flaeche. @param {Page} page @returns {FakeElement} */
const openFilters = (page) => {
  page.at('#cal-filters').click();
  const layer = page.doc.querySelector('[data-filter-layer]');
  const panel = layer?.closest('.modal-panel') ?? layer?.closest('[popover]') ?? layer?.closest('.filter-popover');
  assert.ok(panel, 'the sheet is open');
  return /** @type {FakeElement} */ (panel);
};

test('the filter sheet: people first (mine, then chips), sources and layers as switches, managing calendars for writers', async () => {
  const width = PHONE;
  const modules = { schedule: 'read', waste: 'read' };
  await withCalendar({ view: 'month', width, users: PEOPLE, calendars: LOCAL, modules, local: [['yuvomi:calendar:layer:waste', 'true']], answers: { '/waste/occurrences': { data: [{ id: 1, type_id: 1, type_name: 'Papier', type_color: '#336699', date: TODAY }] } } }, async (page) => {
    const sheet = openFilters(page);
    for (const attr of ['data-filter-layer', 'data-filter-source', 'data-filter-mine', 'data-filter-schedule-display', 'data-filter-waste-type']) {
      const inputs = sheet.querySelectorAll(`input[${attr}]`);
      assert.ok(inputs.length, `${attr} is missing`);
      assert.ok(inputs.every((el) => el.getAttribute('role') === 'switch'), `${attr}: a switch, not a tick`);
    }
    const order = sheet.querySelectorAll('[data-filter-mine], [data-filter="person"], [data-filter-source], [data-filter-layer]').map((el) => (el.hasAttribute('data-filter-mine') ? 'mine' : el.hasAttribute('data-filter') ? 'person' : el.hasAttribute('data-filter-source') ? 'source' : 'layer'));
    assert.deepEqual([...new Set(order)], ['mine', 'person', 'source', 'layer']);
    const { defaultFilterLabels } = await import('../public/utils/filter-sheet.ts');
    assert.equal(defaultFilterLabels().reset, 'common.filtersResetDefault');
    assert.equal(sheet.querySelector('[data-filter-sheet-reset]')?.textContent, defaultFilterLabels().reset, 'the one reset text of all sheets (D2)');
    /** @type {FakeElement} */ (sheet.querySelector('[data-filter-manage-calendars]')).click();
    await page.quiet();
    assert.ok(page.doc.querySelector('.modal-panel .cal-calendar-manager'), 'below the sidebar this is the only way to manage calendars');
  });
  await withCalendar({ view: 'month', width, calendars: [] }, (page) => {
    assert.ok(openFilters(page).querySelector('[data-filter-manage-calendars]'), 'without a calendar this is the way to the first one');
  });
  await withCalendar({ view: 'month', width, access: 'read', calendars: LOCAL }, (page) => {
    assert.equal(openFilters(page).querySelector('[data-filter-manage-calendars]'), null);
  });
});

// --------------------------------------------------------
// #3180: die Ebene der faelligen Aufgaben
// --------------------------------------------------------

test('#3180: die Aufgaben-Ebene ist an der Vorgabe (kein Bestand verliert seine Chips), zaehlt am Knopf aus UND an, und der Reset stellt sie zurueck', async () => {
  for (const [view, selector] of /** @type {[string, string][]} */ ([
    ['month', '.month-day .cal-task-chip'],
    ['week', '.allday-row .cal-task-chip'],
    ['day', '.allday-row .cal-task-chip'],
    ['agenda', '.agenda-task'],
  ])) {
    await withCalendar({ view, width: DESKTOP, tasks: [BINS] }, async (page) => {
      assert.ok(page.container.querySelector(selector), `${view}: die Aufgabe steht ohne Eingriff da - kein Bestand verliert etwas`);
    });
    await withCalendar({ view, width: DESKTOP, tasks: [BINS], local: [['yuvomi:calendar:layer:tasks', 'false']] }, async (page) => {
      assert.equal(page.container.querySelector(selector), null, `${view}: aus dem Speicher ausgeschaltet, kein Chip/keine Zeile mehr`);
    });
  }
  await withCalendar({ view: 'month', width: DESKTOP, tasks: [BINS] }, async (page) => {
    assert.equal(page.at('#cal-filters').textContent.trim(), '', 'an der Vorgabe zaehlt die Ebene nicht als Filter');
    const sheet = openFilters(page);
    const toggle = /** @type {FakeElement} */ (sheet.querySelector('[data-filter-layer="tasks"]'));
    assert.ok(toggle, 'die Ebene steht im Filterblatt');
    flip(toggle, false);
    await page.quiet();
    assert.equal(page.state.layerTasks, false);
    assert.equal(page.container.querySelector('.month-day .cal-task-chip'), null, 'live ausgeschaltet verschwindet der Chip sofort');
    assert.equal(page.at('#cal-filters').textContent.trim(), '1', 'ausgeschaltet zaehlt sie als EIN Filter');
    const sheetAgain = openFilters(page);
    const reset = sheetAgain.querySelectorAll('button').find((el) => el.textContent.includes('common.filtersResetDefault'));
    assert.ok(reset);
    reset.click();
    await page.quiet();
    assert.equal(page.state.layerTasks, true, 'der Reset stellt die Vorgabe (an) wieder her');
    assert.ok(page.container.querySelector('.month-day .cal-task-chip'), 'und der Chip steht wieder da');
    assert.equal(page.at('#cal-filters').textContent.trim(), '', 'kein Filter mehr aktiv');
  });
});

test('beside the sidebar the sheet carries layers only, the count and the reset leave the axes of the sidebar alone (R23)', async () => {
  /** @type {[string, string][]} */
  const local = [['yuvomi:calendar:layer:birthdays', 'false']];
  for (const [width, rail] of /** @type {[number, boolean][]} */ ([[DESKTOP, false], [WIDE, true]])) {
    await withCalendar({ view: 'month', width, users: PEOPLE, calendars: LOCAL, local, events: [SWIM] }, async (page) => {
      page.state.assignedToMe = true;
      page.state.people.add(2);
      page.state.hiddenSources.set('local:9', { name: 'Arbeit', color: null });
      const { renderToolbar } = await import('../public/pages/calendar/toolbar.ts');
      renderToolbar();
      const button = page.at('#cal-filters');
      assert.equal(button.getAttribute('aria-label'), `calendar.filtersActive{"count":${rail ? 1 : 4}}`, 'the name says the count');
      assert.equal(button.textContent.trim(), rail ? '1' : '4');
      const sheet = openFilters(page);
      assert.equal(sheet.querySelectorAll('[data-filter-mine], [data-filter="person"], [data-filter-source]').length > 0, !rail);
      const reset = sheet.querySelectorAll('button').find((el) => el.textContent.includes('common.filtersResetDefault'));
      assert.ok(reset);
      reset.click();
      await page.quiet();
      assert.equal(page.state.layerBirthdays, true, 'reach: the reset ran');
      assert.deepEqual([page.state.assignedToMe, page.state.people.size, page.state.hiddenSources.size], rail ? [true, 1, 1] : [false, 0, 0]);
    });
  }
});

test('when the sidebar comes or goes, the filter button counts anew (R23)', async () => {
  let wide = true;
  const computed = (/** @type {any} */ el) => (el.id === 'cal-sidebar' ? { display: wide ? 'flex' : 'none' } : {});
  await withCalendar({ view: 'month', width: WIDE, calendars: LOCAL, computed }, async (page) => {
    const count = () => `${page.at('#cal-filters').getAttribute('aria-label')} ${page.at('#cal-filters').textContent}`;
    page.resized();
    page.state.assignedToMe = true;
    assert.doesNotMatch(count(), /\d/);
    wide = false;
    page.resized();
    await page.quiet();
    assert.match(count(), /\b1\b/, 'the switch is in the sheet now, so the button counts it');
    wide = true;
    page.resized();
    await page.quiet();
    assert.doesNotMatch(count(), /\d/);
  });
});

// --------------------------------------------------------
// Agenda
// --------------------------------------------------------

test('the agenda is list and detail: wide a row opens beside it, narrow as everywhere else', async () => {
  const rect = () => ({ left: 0, top: 0, width: 300, height: 40 });
  for (const [width, split] of /** @type {[number, boolean][]} */ ([[DESKTOP, true], [PHONE, false]])) {
    const computed = (/** @type {any} */ el) => (el.classList.contains('split-view__detail') ? { display: split ? 'block' : 'none' } : {});
    await withCalendar({ view: 'agenda', width, events: [SWIM], computed, rect }, async (page) => {
      const list = page.at('.split-view.calendar-agenda-split').firstElementChild;
      assert.ok(list?.id === 'agenda-view' && list.classList.contains('split-view__list') && list.classList.contains('page-scrollport'));
      page.at('.agenda-event[data-id="1"]').click();
      await page.quiet();
      const last = page.details.at(-1);
      assert.equal(last?.title, 'Schwimmen');
      assert.equal(last.pane !== undefined && page.at('.split-view__detail').contains(last.pane), split, `${width}: beside the list`);
      assert.equal((page.container.querySelector('[data-md-id].is-selected') !== null), split, `${width}: the row is marked`);
    });
  }
});

test('changing into the agenda draws the days in sight first, redrawing it and a jump draw all (R23)', async () => {
  const events = [1, 2, 3, 4, 5, 6].map((id) => eventRow(id, `2026-09-2${id + 3}T09:00`, `2026-09-2${id + 3}T10:00`, { icon: 'star' }));
  // Each day (and its placeholder) is 300px high in a window of 800px.
  const rect = (/** @type {FakeElement} */ el) => {
    const at = el.parentElement?.id === 'agenda-view' ? el.parentElement.children.indexOf(el) : -1;
    return at < 0 ? null : { left: 0, top: at * 300, width: 300, height: 300 };
  };
  const pending = (/** @type {Page} */ page) => page.container.querySelectorAll('#agenda-view .row-pending').length;
  const days = (/** @type {Page} */ page) => page.container.querySelectorAll('#agenda-view .agenda-day').length;
  /** @type {Set<unknown>} */
  const drawn = new Set();
  const lucide = {
    createIcons: (/** @type {{ el?: FakeElement }} */ { el } = {}) => { for (const icon of el ? [el, ...el.querySelectorAll('i[data-lucide]')] : []) drawn.add(icon); },
  };
  await withCalendar({ view: 'week', width: PHONE, height: 800, events, rect, globals: { lucide } }, async (page) => {
    /** @type {any} */ (page.stage.window).lucide = lucide;
    tab(page, 'agenda').click();
    await until(() => page.container.querySelector('#agenda-view') !== null, 'the agenda');
    assert.ok(pending(page) > 0 && days(page) > 0, `drawn ${days(page)}, waiting ${pending(page)}`);
    await until(() => pending(page) === 0, 'the rest of the days');
    assert.equal(days(page), 6);
    const icons = page.container.querySelectorAll('#agenda-view .agenda-day i[data-lucide]');
    assert.ok(icons.length >= 6 && icons.every((icon) => drawn.has(icon)), 'the days that came later have their icons too');
    const { renderView } = await import('../public/pages/calendar/views/dispatch.ts');
    renderView();
    assert.deepEqual([days(page), pending(page)], [6, 0], 'the agenda again: a filter change must not blank the days below');
  });
  await withCalendar({ view: 'agenda', width: PHONE, height: 800, events, rect }, async (page) => {
    await until(() => pending(page) === 0, 'the first visit');
    const { render } = await import('../public/pages/calendar/index.ts');
    const again = render(/** @type {any} */ (page.container), { user: /** @type {any} */ ({ id: 1, role: 'member' }) });
    await until(() => page.container.querySelector('#agenda-view') !== null, 'the agenda of the second visit');
    assert.ok(pending(page) > 0, 'coming back to the page draws the days in sight first again');
    await again;
  });
  await withCalendar({
    view: 'agenda', width: PHONE, height: 800, events, rect, search: '?open=1', answers: { '/calendar/1': { data: events[0] } },
    globals: { requestAnimationFrame: () => 0 },
  }, (page) => assert.deepEqual([days(page), pending(page)], [6, 0], 'a jump needs its row at once'));
});

/** Frames that come only when the case lets them: `held.on` keeps them, `next()` draws one. */
function heldFrames() {
  /** @type {(() => void)[]} */
  const waiting = [];
  return {
    on: false,
    requestAnimationFrame(/** @type {() => void} */ fn) { if (!this.on) return setTimeout(fn, 0); waiting.push(fn); return 0; },
    async next(/** @type {Page} */ page) { for (const fn of waiting.splice(0)) fn(); await page.quiet(); },
  };
}

/** A desktop wide enough for the agenda's detail column. */
const SPLIT = {
  width: WIDE, events: [SWIM],
  computed: (/** @type {any} */ el) => (el.classList.contains('split-view__detail') ? { display: 'block' } : {}),
  rect: () => ({ left: 0, top: 0, width: 300, height: 40 }),
};

test('a change of view draws one part per frame: title, view, detail column, sidebar (#2358)', async () => {
  const held = heldFrames();
  await withCalendar({ ...SPLIT, view: 'month', globals: { requestAnimationFrame: held.requestAnimationFrame.bind(held) } }, async (page) => {
    const before = label(page);
    const upNext = () => page.at('#cal-sidebar').querySelector('.cal-upnext') !== null;
    const seen = () => ({
      title: label(page) !== before, view: page.container.querySelector('#agenda-view') !== null,
      detail: page.container.querySelector('[data-md-id].is-selected') !== null, sidebar: !upNext(),
    });
    assert.ok(upNext(), 'reach: only the agenda has no "up next" in the sidebar');
    held.on = true;
    tab(page, 'agenda').click();
    await until(() => seen().title, 'the title');
    assert.deepEqual(seen(), { title: true, view: false, detail: false, sidebar: false });
    await held.next(page);
    assert.deepEqual(seen(), { title: true, view: true, detail: false, sidebar: false });
    assert.equal(page.at('[data-md-empty]').hidden, true, '"pick an entry" does not flash before one is picked');
    await held.next(page);
    assert.deepEqual(seen(), { title: true, view: true, detail: true, sidebar: false });
    await held.next(page);
    assert.deepEqual(seen(), { title: true, view: true, detail: true, sidebar: true });
  });
  await withCalendar({ ...SPLIT, events: [], view: 'month' }, async (page) => {
    tab(page, 'agenda').click();
    await page.quiet();
    assert.equal(page.at('[data-md-empty]').hidden, false, 'without an entry the column says so');
  });
});

test('leaving the calendar while the agenda is still drawn leaves the next address alone (#2358)', async () => {
  const held = heldFrames();
  await withCalendar({ ...SPLIT, view: 'month', globals: { requestAnimationFrame: held.requestAnimationFrame.bind(held) } }, async (page) => {
    const before = label(page);
    held.on = true;
    tab(page, 'agenda').click();
    await until(() => label(page) !== before, 'the title');
    await held.next(page);
    globalThis.history.pushState({}, '', '/tasks'); // the router moves the address, the page still stands
    await held.next(page);
    await held.next(page);
    assert.deepEqual([globalThis.location.pathname, globalThis.location.search], ['/tasks', '']);
  });
});

test('a day tapped in the month that still stands does not stop the new view (#2358)', async () => {
  const held = heldFrames();
  await withCalendar({ view: 'month', width: PHONE, events: [SWIM], globals: { requestAnimationFrame: held.requestAnimationFrame.bind(held) } }, async (page) => {
    const before = label(page);
    held.on = true;
    tab(page, 'week').click();
    await until(() => label(page) !== before, 'the title');
    cell(page, '2026-09-10').click();
    assert.equal(page.state.cursor, '2026-09-10', 'reach: the tap chose the day');
    held.on = false;
    await held.next(page);
    assert.ok(page.container.querySelector('.week-view') && !page.container.querySelector('#month-grid'), 'the week stands under its title');
  });
});

test('focus and scroll position stand while the parts of a change of view arrive (#2358)', async () => {
  for (const view of ['agenda', 'week']) {
    const held = heldFrames();
    await withCalendar({ ...SPLIT, view: 'month', globals: { requestAnimationFrame: held.requestAnimationFrame.bind(held) } }, async (page) => {
      const before = label(page);
      held.on = true;
      const chosen = tab(page, view);
      chosen.focus();
      chosen.click();
      await until(() => label(page) !== before, 'the title');
      assert.ok(page.doc.activeElement === chosen, `${view}: with the title`);
      await held.next(page);
      const port = /** @type {any} */ (page.at('#cal-body .page-scrollport'));
      port.scrollTop = 120; // someone scrolls the new view while the rest is on its way
      for (const part of ['detail column', 'sidebar', 'nothing more']) {
        await held.next(page);
        assert.ok(page.at('#cal-body .page-scrollport') === port, `${view}, ${part}: the view is not drawn again`);
        assert.equal(port.scrollTop, 120, `${view}, ${part}: the position stands`);
        assert.ok(page.doc.activeElement === chosen, `${view}, ${part}: the focus stays on the chosen tab`);
      }
    });
  }
});

test('a second change of view while the first is drawn: the last one stands, nothing of the first comes late (#2358)', async () => {
  for (const frames of [0, 1, 2]) {
    const held = heldFrames();
    await withCalendar({ ...SPLIT, view: 'month', globals: { requestAnimationFrame: held.requestAnimationFrame.bind(held) } }, async (page) => {
      const before = label(page);
      held.on = true;
      tab(page, 'agenda').click();
      await until(() => label(page) !== before, 'the title of the agenda');
      for (let i = 0; i < frames; i += 1) await held.next(page);
      assert.equal(page.container.querySelector('#agenda-view') !== null, frames > 0, 'reach');
      const shown = page.details.length;
      const body = /** @type {any} */ (page.at('#cal-body'));
      const redraw = body.replaceChildren;
      let draws = 0;
      body.replaceChildren = function count(/** @type {unknown[]} */ ...nodes) { if (this.children.length) draws += 1; return redraw.apply(this, nodes); };
      tab(page, 'week').click();
      held.on = false;
      await held.next(page);
      await page.quiet();
      assert.deepEqual([page.state.view, page.calState._agendaMd, page.details.length], ['week', null, shown], `after ${frames} frames`);
      assert.equal(draws, 1, 'the first change does not draw the view of the second, whose data may still be on the way');
      assert.ok(page.container.querySelector('.week-view') && !page.container.querySelector('#agenda-view'));
      assert.ok(page.at('#cal-sidebar').querySelector('.cal-upnext'), 'the sidebar is the one of the week');
      assert.match(label(page), /weekNumberLabel/);
    });
  }
});

test('a row chosen before the detail column has its frame opens in the column (#2358)', async () => {
  const held = heldFrames();
  await withCalendar({ ...SPLIT, view: 'month', globals: { requestAnimationFrame: held.requestAnimationFrame.bind(held) } }, async (page) => {
    const before = label(page);
    held.on = true;
    tab(page, 'agenda').click();
    await until(() => label(page) !== before, 'the title');
    await held.next(page);
    tab(page, 'agenda').focus();
    page.at('.agenda-event[data-id="1"]').click();
    await page.quiet();
    assert.ok(page.at('.split-view__detail').contains(page.details.at(-1)?.pane), 'beside the list, not over the page');
    await held.next(page);
    await held.next(page);
    assert.equal(page.calState._agendaMd.selectedId()?.startsWith('1'), true, 'the late frame changes nothing');
  });
});

test('the period keeps room for the widest title of all views, as far as the row has it (#2358)', async () => {
  // A character is 10px wide; the row holds 36 + 1 + arrows 88 + title + tabs + filter.
  const rect = (/** @type {number} */ inner) => (/** @type {FakeElement} */ el) => {
    const box = (/** @type {number} */ width) => ({ left: 0, top: 0, width, height: 40 });
    if (el.id === 'cal-toolbar') return box(inner);
    if (el.classList.contains('page-toolbar__center')) return box(88 + 10 * (el.querySelector('#cal-label')?.textContent.length ?? 0));
    if (el.classList.contains('page-toolbar__period-title')) return box(10 * el.textContent.length);
    if (el.classList.contains('cal-toolbar__views')) return box(300);
    return box(0);
  };
  const room = (/** @type {Page} */ page) => /** @type {any} */ (page.at('.page-toolbar__center')).style.getPropertyValue('--period-room');
  /** @type {Set<string>} */
  const wide = new Set();
  for (const view of ['month', 'week', 'day', 'agenda']) {
    await withCalendar({ view, width: DESKTOP, rect: rect(5000) }, async (page) => {
      wide.add(room(page));
      const before = room(page);
      tab(page, view === 'month' ? 'day' : 'month').click();
      await page.quiet();
      assert.equal(room(page), before, 'a change of view leaves it');
    });
  }
  assert.equal(wide.size, 1, `the same room in every view: ${[...wide]}`);
  assert.match([...wide][0], /^\d+px$/);
  // A tight row gives what it has, short of the last pixels: rounded widths must not break it.
  const need = await withCalendar({ view: 'month', width: DESKTOP, rect: rect(5000) }, (page) => 88 + 10 * label(page).length + 300 + 152);
  await withCalendar({ view: 'month', width: DESKTOP, rect: rect(need + 40.5) }, (page) => {
    assert.ok(page.at('#cal-toolbar').classList.contains('cal-toolbar--one-row'), 'reach: one row');
    const given = parseFloat(room(page)) - (need - 300 - 152);
    assert.ok(given >= 30 && given <= 38, `of 40.5px to spare it takes ${given}`);
  });
  await withCalendar({ view: 'month', width: PHONE, rect: rect(390) }, (page) => assert.equal(room(page), '', 'only where the head is one row'));
});

// --------------------------------------------------------
// Sprungziele
// --------------------------------------------------------

test('?open= loads the event and stands on the day of the link, in both forms', async () => {
  const row = eventRow(12, '2026-10-07T09:00', '2026-10-07T10:00', { title: 'Chor' });
  for (const [search, day] of [['?open=12.2026-10-14', '2026-10-14'], ['?open=12&date=2026-10-14', '2026-10-14'], ['?open=12', '2026-10-07']]) {
    await withCalendar({ view: 'agenda', width: DESKTOP, search, events: [row], answers: { '/calendar/12': { data: row } } }, (page) => {
      assert.ok(page.asked.some((path) => path.startsWith('/calendar/12')), `${search}: the event is loaded`);
      assert.equal(page.state.cursor, day, search);
    });
  }
  // Beside the list a bare number stays with the page: it alone knows the occurrence the link means.
  const series = ['2026-10-07', '2026-10-14'].map((day) => eventRow(12, `${day}T09:00`, `${day}T10:00`, { title: 'Chor' }));
  const split = {
    computed: (/** @type {any} */ el) => (el.classList.contains('split-view__detail') ? { display: 'block' } : {}),
    rect: () => ({ left: 0, top: 0, width: 300, height: 40 }),
  };
  await withCalendar({ view: 'agenda', width: DESKTOP, search: '?open=12&date=2026-10-14', events: series, answers: { '/calendar/12': { data: series[0] } }, ...split }, (page) => {
    assert.equal(page.calState._agendaMd.selectedId(), '12.2026-10-14');
  });
  await withCalendar({ view: 'agenda', width: DESKTOP, search: '?open=abc' }, (page) => assert.equal(page.state.cursor, TODAY, 'another form is not guessed at'));
});

// --------------------------------------------------------
// Wischen
// --------------------------------------------------------

/** Ein Finger von x nach x, waagerecht. @param {Page} page @param {number[]} xs */
const swipe = async (page, xs) => {
  const body = page.at('#cal-body');
  const at = (/** @type {number} */ x) => ({ touches: [{ clientX: x, clientY: 300 }], target: body, cancelable: true });
  body.dispatchEvent({ type: 'touchstart', ...at(xs[0]) });
  for (const x of xs.slice(1)) body.dispatchEvent({ type: 'touchmove', ...at(x) });
};
const TOUCH = { navigator: { maxTouchPoints: 5, userAgent: '', platform: '' }, requestIdleCallback: (/** @type {() => void} */ fn) => { fn(); return 1; } };

test('swiping turns the page: the neighbour waits parked, its axis stands still, letting go steps (R21 D2, S8)', async () => {
  const rect = (/** @type {FakeElement} */ el) => (el.classList.contains('week-view__times') ? { left: 0, top: 0, width: 44, height: 800 } : { left: 0, top: 0, width: 390, height: 800 });
  await withCalendar({ view: 'week', width: PHONE, globals: TOUCH, rect }, async (page) => {
    const parked = () => page.container.querySelectorAll('.period-swipe-ghost--parked');
    await until(() => parked().length === 2, 'both neighbours');
    const [next] = parked();
    assert.ok(next.querySelector('.week-view__col[data-date="2026-09-27"]'), 'the next three days, drawn by the week itself');
    await swipe(page, [300, 280, 200]);
    const live = /** @type {FakeElement} */ (page.at('#cal-body').firstElementChild);
    assert.equal(next.classList.contains('period-swipe-ghost--parked'), false, 'the parked picture itself is uncovered');
    assert.equal(live.style.transform, 'translateX(-100px)');
    assert.equal(next.style.transform, `translateX(${390 - 44 - 100}px)`, 'its columns follow on the own ones, without the time axis between');
    for (const panel of [live, next]) for (const axis of ['.week-view__times', '.week-view__time-gutter']) assert.match(String(panel.querySelector(axis)?.style.transform), /translateX/, `${axis} counters the pull`);
    page.at('#cal-body').dispatchEvent({ type: 'touchend', touches: [] });
    await until(() => page.state.cursor === '2026-09-27', 'the step');
    await page.quiet();
    assert.ok(page.container.querySelector('#cal-body .week-view__col[data-date="2026-09-27"]'));
    await until(() => parked().length === 2, 'the neighbours of the new period');
    assert.equal(parked().some((ghost) => ghost === next), false, 'the old pictures are gone');
  });
});

test('swiping the day: the neighbour never covers the hours beside its column (R21 D2)', async () => {
  const rect = (/** @type {FakeElement} */ el) => (el.classList.contains('day-view__col') ? { left: 44, top: 0, width: 346, height: 800 } : { left: 0, top: 0, width: 390, height: 800 });
  await withCalendar({ view: 'day', width: PHONE, globals: TOUCH, rect }, async (page) => {
    await until(() => page.container.querySelectorAll('.period-swipe-ghost--parked').length === 2, 'both neighbours');
    await swipe(page, [300, 280, 200]);
    const next = page.at('.period-swipe-ghost:not(.period-swipe-ghost--parked)');
    assert.equal(next.style.clipPath, 'inset(0 0 0 44px)');
    assert.equal(next.style.transform, 'translateX(246px)', 'it follows by the width of the column');
    for (const panel of [page.at('#cal-body').firstElementChild, next]) assert.match(String(panel?.querySelector('.day-view__times')?.style.transform), /translateX/, 'the hours stand still');
  });
});

test('a parked month measures its cells once, not again when it is uncovered (R21 S8)', async () => {
  let reads = 0;
  const rect = (/** @type {FakeElement} */ el) => {
    if (el.classList.contains('month-day') && el.closest('.period-swipe-ghost')) reads += 1;
    return { left: 0, top: 0, width: 390, height: 60 };
  };
  await withCalendar({ view: 'month', width: PHONE, globals: TOUCH, rect, computed: () => ({ paddingBottom: '0px' }), events: [eventRow(1, '2026-10-05T09:00', '2026-10-05T10:00')] }, async (page) => {
    await until(() => page.container.querySelectorAll('.period-swipe-ghost--parked').length === 2, 'both neighbours');
    assert.ok(reads > 0, 'reach: parking measures');
    reads = 0;
    await swipe(page, [300, 280, 200]);
    assert.equal(page.container.querySelectorAll('.period-swipe-ghost:not(.period-swipe-ghost--parked)').length, 1, 'reach: the neighbour is uncovered');
    assert.equal(reads, 0);
    assert.match(String(page.at('.month-weekdays').style.transform), /translateX/, 'the weekdays stand still');
  });
});

// --------------------------------------------------------
// Tasten
// --------------------------------------------------------

/** Die Tasten der Shell am Dokument der Seite. @param {Page} page */
const withShortcuts = async (page) => {
  const { initKeyboardShortcuts, showHelpModal } = await import('../public/shell/router/shortcuts.ts');
  initKeyboardShortcuts();
  const press = async (/** @type {string | undefined} */ key, /** @type {Record<string, unknown>} */ over = {}) => {
    let prevented = false;
    page.doc.dispatchEvent(/** @type {any} */ ({ type: 'keydown', key, preventDefault: () => { prevented = true; }, ...over }));
    await page.quiet();
    return prevented;
  };
  return { press, showHelpModal };
};

test('keys on the calendar: t, j, k and the arrows page, a letter for each view (P1)', async () => {
  await withCalendar({ view: 'month', width: DESKTOP }, async (page) => {
    const { press } = await withShortcuts(page);
    for (const [key, view] of [['w', 'week'], ['b', 'blocks'], ['p', 'people'], ['d', 'day'], ['a', 'agenda'], ['m', 'month']]) {
      await press(key);
      assert.equal(page.state.view, view, key);
    }
    for (const [key, cursor] of [['j', '2026-10-01'], ['k', TODAY], ['ArrowRight', '2026-10-01'], ['t', TODAY], ['ArrowLeft', '2026-08-01']]) {
      await press(key);
      assert.equal(page.state.cursor, cursor, key);
    }
    page.at('#cal-filters').focus();
    await press('ArrowRight');
    assert.equal(page.state.cursor, '2026-08-01', 'an arrow belongs to the control that has the focus');
    page.at('#cal-next').focus();
    await press('ArrowRight');
    assert.equal(page.state.cursor, '2026-09-24', 'but the arrows of the period let it through');
    await press('g');
    await press('d');
    assert.deepEqual([page.visited, page.state.view], [['/'], 'month'], '"g d" goes home and does not open the day');
  });
});

test('elsewhere the same letters do nothing, and the help names only keys that work here', async () => {
  await withCalendar({ view: 'month', width: DESKTOP }, async (page) => {
    const { press, showHelpModal } = await withShortcuts(page);
    const help = () => { showHelpModal(); page.doc.querySelector('#shared-modal-overlay')?.remove(); return page.opened.at(-1).content; };
    assert.match(help(), /calendar\.viewAgenda/);
    globalThis.location.pathname = '/tasks';
    await press('d');
    assert.equal(page.state.view, 'month');
    assert.doesNotMatch(help(), /calendar\.viewAgenda/);
    assert.match(help(), /shortcuts\.new/, 'reach: the global keys stay');
  });
});

test('a keydown without a key (password autofill) throws nothing and triggers nothing', async () => {
  const { shellState } = await import('../public/shell/router/state.ts');
  const before = shellState._openSearch;
  let searches = 0;
  shellState._openSearch = () => { searches += 1; };
  try {
    await withCalendar({ view: 'month', width: DESKTOP }, async (page) => {
      const { press } = await withShortcuts(page);
      for (const over of [{}, { ctrlKey: true }, { metaKey: true }]) assert.equal(await press(undefined, over), false);
      assert.equal(searches, 0);
      assert.equal(await press('/'), true);
      assert.equal(await press('K', { ctrlKey: true }), true);
      assert.equal(searches, 2, 'real keys pass the same listener');
    });
  } finally {
    shellState._openSearch = before;
  }
});

// --------------------------------------------------------
// Termin-Dialog
// --------------------------------------------------------

test('the two questions before saving a series leave the editor open', async () => {
  const { confirmCalendarOverrideOrphans, confirmLocalWholeSeriesEdit } = await import('../public/pages/calendar/series-scope.ts');
  /** @type {any[]} */
  const asked = [];
  await withCalendar({ width: DESKTOP, globals: { __confirmOverModal: (/** @type {string} */ title, /** @type {any} */ opts) => { asked.push([title, opts.closeOnConfirm]); return true; } } }, async () => {
    await confirmCalendarOverrideOrphans(2);
    await confirmLocalWholeSeriesEdit(/** @type {any} */ (SWIM));
  });
  assert.deepEqual(asked, [['calendar.overrideOrphanConfirmTitle{"count":2}', false], ['calendar.editWholeSeriesOnlyTitle', false]]);
});

test('Enter on an empty day of the month hands the focus to its hint, not to the "Day" tab (R20 D6)', async () => {
  await withCalendar({ view: 'month', width: DESKTOP }, async (page) => {
    page.press(cell(page, '2026-09-10'), 'Enter');
    await page.quiet();
    assert.equal(page.state.view, 'day');
    assert.equal(/** @type {any} */ (page.doc.activeElement)?.id, 'day-empty-hint');
    assert.equal(page.at('#day-empty-hint').getAttribute('tabindex'), '-1', 'it can take the focus');
  });
  await withCalendar({ view: 'month', width: DESKTOP, events: [SWIM] }, async (page) => {
    page.press(cell(page, TODAY), 'Enter');
    await page.quiet();
    assert.match(/** @type {any} */ (page.doc.activeElement)?.textContent ?? '', /Schwimmen/, 'with an entry the entry');
  });
});

// --------------------------------------------------------
// Leseansicht eines Termins
// --------------------------------------------------------

/** Tippt den Termin an und wartet, bis seine Leseansicht steht. @param {Page} page @param {number} [id] */
const openEvent = async (page, id = 1) => {
  page.at(`#cal-body [data-id="${id}"]`).click();
  await until(() => page.details.length > 0, 'the detail view');
  return page.details.at(-1);
};
/** @param {any[]} sections @param {string} icon */
const rowOf = (sections, icon) => sections.find((row) => row?.icon === icon);

test('the detail view of an event: when and who in the head, its rows name series, reminders, visibility and a free name', async () => {
  const series = { ...SWIM, recurrence_rule: 'FREQ=WEEKLY', tzid: 'Europe/Berlin', assigned_users: PEOPLE, visibility: 'private' };
  /** @type {any[]} */
  const rules = [];
  const globals = {
    __recurrenceRow: (/** @type {any[]} */ ...args) => { rules.push(args); return { icon: 'repeat', label: 'series', value: args[0] ?? '' }; },
    __assignedRow: (/** @type {any[]} */ ...args) => ({ icon: 'user', label: args[1], value: args[2] }),
  };
  await withCalendar({ view: 'week', width: DESKTOP, events: [series], globals }, async (page) => {
    const view = await openEvent(page);
    assert.equal(view.head.subtitleLabel, 'calendar.detailWhen', 'a screen reader still hears "when"');
    assert.match(view.head.subtitle, /09:00.*10:00/);
    assert.ok(view.head.dot, 'a dot in the colour of the event');
    assert.equal(view.accentColor, undefined, 'and no stripe beside it');
    assert.deepEqual(view.head.people, PEOPLE);
    assert.equal(view.sections.some((/** @type {any} */ row) => row?.label === 'calendar.detailWhen'), false, 'the time is not said twice');
    assert.equal(rowOf(view.sections, 'repeat').value, 'FREQ=WEEKLY');
    assert.deepEqual(rules[0], ['FREQ=WEEKLY', { seriesZone: 'Europe/Berlin', seriesStart: series.start_datetime }]);
    assert.ok(rowOf(view.sections, 'users'), 'who sees it');
    assert.equal(rowOf(view.sections, 'user'), undefined, 'people with an account stand in the head');
  });
  await withCalendar({ view: 'week', width: DESKTOP, events: [{ ...SWIM, assigned_name: 'Oma' }], globals }, async (page) => {
    const view = await openEvent(page);
    assert.deepEqual([rowOf(view.sections, 'user').label, rowOf(view.sections, 'user').value], ['calendar.assignedLabel', 'Oma']);
  });
});

test('the place: its row carries map and copy as actions, the text stays text, a meeting link has no map (#1110, #2535)', async () => {
  for (const [location, ids] of /** @type {[string | null, string[] | undefined][]} */ ([
    ['Marktplatz 1', ['detail-open-map', 'detail-copy-address']],
    ['https://meet.example.org/abc', ['detail-copy-address']],
    ['  ', undefined],
    [null, undefined],
  ])) {
    await withCalendar({ view: 'week', width: DESKTOP, events: [{ ...SWIM, location }] }, async (page) => {
      const view = await openEvent(page);
      const row = rowOf(view.sections, 'map-pin');
      assert.deepEqual(row.action?.map((/** @type {any} */ a) => a.id), ids, String(location));
      assert.equal(row.value, location ?? '');
      assert.equal(row.node ?? row.href, undefined, 'free text is no link');
      assert.equal(view.actions.some((/** @type {any} */ a) => /map|address/.test(a.id)), false, 'not in the footer');
      const map = row.action?.find((/** @type {any} */ a) => a.id === 'detail-open-map');
      if (!map) return;
      const opened = /** @type {string[]} */ ([]);
      const before = window.open;
      window.open = /** @type {any} */ ((/** @type {string} */ href) => { opened.push(href); });
      try { map.onClick(); } finally { window.open = before; }
      assert.equal(opened.length, 1, 'the action opens the map');
      assert.match(decodeURIComponent(opened[0]), /Marktplatz(?: |\+)1/);
    });
  }
});

test('the detail view opens before the reminders are there and gets their row later; the form waits for them', async () => {
  /** @type {() => void} */
  let arrive = () => {};
  const late = new Promise((resolve) => { arrive = () => resolve({ data: [{ remind_at: new Date(`${TODAY}T08:45:00`).toISOString() }] }); });
  await withCalendar({ view: 'week', width: DESKTOP, events: [SWIM] }, async (page) => {
    const api = /** @type {any} */ (globalThis).__apiStub;
    const get = api.get;
    api.get = (/** @type {string} */ path) => (path.startsWith('/reminders/all') ? (page.asked.push(path), late) : get(path));
    const view = await openEvent(page);
    assert.ok(page.asked.some((path) => path.startsWith('/reminders/all?entity_type=event&entity_id=1')), 'they are on their way');
    assert.equal(rowOf(view.sections, 'bell').value, '');
    assert.deepEqual(page.updates, []);
    let ready = false;
    view.edit.ready.then(() => { ready = true; });
    const form = view.edit.standalone();
    await page.quiet();
    assert.deepEqual([ready, page.opened.length], [false, 0], 'a form without them would delete them on saving');
    arrive();
    await form;
    assert.equal(ready, true);
    assert.equal(page.opened.length, 1, 'the form follows');
    assert.equal(page.doc.querySelectorAll('.modal-panel .js-reminder-remove').length, 1, 'with its reminder');
    await until(() => page.updates.length > 0, 'the row of the reminder');
    assert.equal(rowOf(page.updates[0], 'bell').value, 'reminders.offset15min');
  });
});

test('deleting an event stands back at the start of the footer; the sync targets are asked for by the form only', async () => {
  await withCalendar({ view: 'week', width: DESKTOP, events: [SWIM] }, async (page) => {
    const view = await openEvent(page);
    await page.quiet();
    const remove = view.actions.find((/** @type {any} */ a) => a.id === 'detail-delete');
    assert.deepEqual([remove.variant, remove.align], ['danger-outline', 'start']);
    const targets = () => page.asked.filter((path) => path.includes('targets')).length;
    assert.equal(targets(), 0, 'looking costs no round trip');
    const panel = page.doc.createElement('div');
    page.doc.body.append(panel);
    view.edit.mount(panel, panel);
    await page.quiet();
    assert.ok(panel.querySelector('#modal-start-date'), 'the form stands in the pane it was given');
    assert.ok(targets() > 0, 'the form asks');
  });
});

test('every action of the footer closes the detail view without the question about unsaved changes', async () => {
  const ics = { ...SWIM, external_source: 'ics', user_modified: 1 };
  // A number of its own for the one deleted: the page keeps it hidden while it can be undone.
  for (const [id, over] of /** @type {[string, any][]} */ ([['detail-delete', { ...SWIM, id: 88 }], ['detail-ics-reset', ics], ['detail-duplicate', SWIM]])) {
    await withCalendar({ view: 'week', width: DESKTOP, events: [over], globals: { __confirmOverModal: () => true, __confirmModal: () => true } }, async (page) => {
      const view = await openEvent(page, over.id);
      /** @type {unknown[]} */
      const closed = [];
      await view.actions.find((/** @type {any} */ a) => a.id === id).onClick({ close: async (/** @type {unknown} */ how) => { closed.push(how); } });
      assert.deepEqual(closed, [{ force: true }], id);
      await page.quiet();
    });
  }
});

test('a task in the calendar opens over it, for the person who is signed in (#918)', async () => {
  for (const [creator, may] of /** @type {[number, boolean][]} */ ([[1, true], [2, false]])) {
    const row = { ...BINS, category: 'household', created_by: creator, locked: 1, subtasks: [], tags: [] };
    const answers = { '/tasks/7': { data: row }, '/tasks/meta/options': { users: PEOPLE, categories: [{ key: 'household', label: 'Haushalt' }], tags: [] } };
    await withCalendar({ view: 'week', width: DESKTOP, tasks: [BINS], modules: { tasks: 'write' }, answers }, async (page) => {
      Object.defineProperty(page.doc, 'styleSheets', { configurable: true, value: [{ href: '/styles/tasks.css' }] });
      page.at('.allday-row .cal-task-chip').click();
      await until(() => page.details.length > 0, 'the task');
      assert.equal(page.details[0].title, 'Tonne raus');
      assert.equal(Boolean(page.details[0].edit), may, `a locked task, made by person ${creator}`);
      assert.deepEqual(page.visited, [], 'the calendar stays');
    });
  }
});

test('a visit of the household help goes to its module, not into a detail view', async () => {
  await withCalendar({ view: 'week', width: DESKTOP, events: [{ ...SWIM, housekeeping_visit_id: 31 }] }, async (page) => {
    page.at('#cal-body [data-id="1"]').click();
    await page.quiet();
    assert.deepEqual([page.visited, page.details.length], [['/housekeeping?editVisit=31'], 0]);
  });
});
