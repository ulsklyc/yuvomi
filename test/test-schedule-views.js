/**
 * Modul: Schichtplan - Tag, Woche, Monat.
 * Zweck: was die drei Ansichten neu tun: die gemeinsame freie Zeit, die Wahl der Personen, die Uebernahme der
 *        alten Ansichten und Adressen, das Eintragen ueber einen Zeitraum (ein Bulk-Aufruf, exaktes
 *        Zurueck), Urlaub/Krank mit Rueckfrage, das Ausfuellen im Monat samt seiner Knoepfe im Kopf und das
 *        kurze Wort einer neuen Schichtart.
 * Ausfuehren: npm run test:schedule-views
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withSchedule, shiftTypeRow, settle } from './schedule-harness.js';

const model = await import('../public/pages/schedule/model.ts');
const viewState = await import('../public/pages/schedule/view-state.ts');
const absence = await import('../public/pages/schedule/absence.ts');
const { scheduleViewFromPath } = await import('../public/utils/schedule-tabs.ts');

const early = shiftTypeRow();
const vacation = shiftTypeRow({ id: 2, name: 'Urlaub', short_code: 'U', start_time: null, end_time: null, is_all_day: 1 });
const entry = (/** @type {any} */ date_key, /** @type {any} */ user_id, /** @type {any} */ type, over = {}) => ({ date_key, user_id, shift_type: type, source: 'override', field_values: {}, ...over });
const times = (/** @type {any} */ start_time, /** @type {any} */ end_time) => shiftTypeRow({ start_time, end_time });
const days = (/** @type {any} */ entries, /** @type {any} */ ids, date = '2026-10-14') => ids.map((/** @type {any} */ id) => model.personDay(model.indexEntries(entries), date, id));

test('common free time: the longest window of an hour, from now for today, all-day entries block nothing', () => {
  const entries = [entry('2026-10-14', 1, times('08:00', '12:00')), entry('2026-10-14', 2, times('14:00', '22:00'))];
  assert.deepEqual(model.commonFree(days(entries, [1, 2])), { kind: 'between', from: 360, to: 480 }, 'two equal windows: the first');
  assert.deepEqual(model.commonFree(days(entries, [1, 2]), { nowMinutes: 9 * 60 }), { kind: 'between', from: 720, to: 840 });
  assert.deepEqual(model.commonFree(days(entries, [1, 2]), { nowMinutes: 15 * 60 }), { kind: 'from', from: 22 * 60 });
  assert.deepEqual(model.commonFree(days([entry('2026-10-14', 1, vacation)], [1, 2])), { kind: 'allDay' });
  assert.deepEqual(model.commonFree(days([entry('2026-10-14', 1, times('06:00', '23:30'))], [1, 2])), { kind: 'never' });
});

test('a night reaches into the next day, ends at midnight on its own day and blocks both', () => {
  const night = entry('2026-10-13', 1, times('22:00', '06:00'));
  const [today] = days([night], [1]);
  assert.deepEqual(today.cont, [night]);
  assert.deepEqual(model.daySpans(today), [[0, 360]]);
  assert.deepEqual(model.clockSpan(night), [22 * 60, 24 * 60]);
});

test('field values used before: newest first, each once, the rotation days last', () => {
  const overrides = [{ date_key: '2026-10-01', updated_at: '1', field_values: { 7: '3B' } }, { date_key: '2026-10-02', updated_at: '3', field_values: { 7: 'ICU' } }];
  const extras = [{ date_key: '2026-10-03', updated_at: '2', field_values: { 7: '3B' } }];
  assert.deepEqual(model.recentFieldValues(7, { overrides, extras, patterns: [{ days: [{ field_values: { 7: 'ER' } }] }] }), ['ICU', '3B', 'ER']);
});

test('older addresses lead to the view that took their place', () => {
  assert.equal(scheduleViewFromPath('/schedule/overview'), 'week');
  assert.equal(scheduleViewFromPath('/schedule/shifts'), 'setup');
  assert.equal(scheduleViewFromPath('/schedule/patterns'), 'month');
  assert.equal(scheduleViewFromPath('/schedule'), null, 'the bare address is the remembered view');
});

test('without a remembered view the day opens as a list; the choices are kept per account', async () => {
  await withSchedule({ types: [early] }, async () => {
    const { accountKey } = await import('../public/utils/account-storage.ts');
    const key = (/** @type {string} */ name) => /** @type {string} */ (accountKey(`yuvomi:schedule:${name}`, 1));
    for (const name of ['view', 'day:mode']) localStorage.removeItem(key(name));
    assert.equal(viewState.savedView(), 'day');
    assert.equal(viewState.savedDayMode(), 'list');
    localStorage.setItem(key('view'), 'week');
    localStorage.setItem(key('day:mode'), 'timeline');
    assert.equal(viewState.savedView(), 'week');
    assert.equal(viewState.savedDayMode(), 'timeline');
  });
});

test('Month starts with me, the other views with everyone; a tap picks one person, a second tap all', async () => {
  const two = { data: [{ id: 1, display_name: 'Admin' }, { id: 2, display_name: 'Sam' }] };
  await withSchedule({ types: [early], answers: { '/schedule/household-members': two } }, () => {
    assert.deepEqual(viewState.shownIds('day', null), [1, 2]);
    assert.deepEqual(viewState.shownIds('month', null), [1]);
    assert.deepEqual(viewState.shownIds('month', 'all'), [1, 2]);
    assert.deepEqual(viewState.shownIds('day', [99]), [1, 2], 'a stored person who is gone');
    assert.deepEqual(viewState.toggledFilter(2, [1, 2]), [2]);
    assert.equal(viewState.toggledFilter(2, [2]), 'all');
  });
});

test('a range is picked in either order; a third tap starts again', () => {
  assert.deepEqual(absence.pickDay({ from: null, to: null }, '2026-10-20'), { from: '2026-10-20', to: null });
  assert.deepEqual(absence.pickDay({ from: '2026-10-20', to: null }, '2026-10-18'), { from: '2026-10-18', to: '2026-10-20' });
  assert.deepEqual(absence.pickDay({ from: '2026-10-18', to: '2026-10-20' }, '2026-10-01'), { from: '2026-10-01', to: null });
  assert.equal(absence.rangeDates('2026-12-30', '2027-01-02').length, 4);
});

const overrides = [{ date_key: '2026-10-20', user_id: 1, shift_type_id: 1, note: 'Schluessel', field_values: { 7: '3B' } }];
const typeWithField = shiftTypeRow({ fields: [{ id: 7, name: 'Station', show_in_overlay: true }] });

test('a range is written in one bulk request; undo restores note and field values and clears the other days', async () => {
  /** @type {any} */
  let undo = null;
  await withSchedule({ types: [typeWithField, vacation], answers: { '/schedule/overrides': { data: overrides } } }, async (page) => {
    window.yuvomi.showToast = (message, type, duration, action) => { undo ??= typeof action === 'function' ? action : action?.onClick; return true; };
    const { __test: daySheet } = await import('../public/pages/schedule/day-sheet.ts');
    await daySheet.changeRange({ userId: 1, dates: ['2026-10-20', '2026-10-21'], typeId: 2, message: 'm', refresh: async () => {} });
    assert.deepEqual(page.bodies, [['PUT', '/schedule/overrides/bulk', { user_id: 1, days: [{ date_key: '2026-10-20', shift_type_id: 2 }, { date_key: '2026-10-21', shift_type_id: 2 }], clear: [] }]]);
    page.bodies.length = 0;
    await undo();
    await settle(20);
    assert.deepEqual(page.bodies, [
      ['PUT', '/schedule/overrides/bulk', { user_id: 1, clear: ['2026-10-21'], days: [{ date_key: '2026-10-20', shift_type_id: 1, note: 'Schluessel', field_values: { 7: '3B' }, start_time: null, end_time: null, keep_lessons: false }] }],
    ]);
  });
});

test('undo restores what the day held just before the tap, not what the page loaded earlier', async () => {
  /** @type {any} */
  let undo = null;
  const rows = structuredClone(overrides);
  await withSchedule({ types: [typeWithField, vacation], answers: { '/schedule/overrides': { data: rows } }, write: daysWrite(rows) }, async (page) => {
    window.yuvomi.showToast = (message, type, duration, action) => { undo ??= typeof action === 'function' ? action : action?.onClick; return true; };
    const { __test: daySheet } = await import('../public/pages/schedule/day-sheet.ts');
    // Written from another device after the page was loaded.
    Object.assign(rows[0], { note: 'neu', field_values: { 7: 'ICU' } });
    await daySheet.sendDay(1, '2026-10-20', [{ kind: 'shift', typeId: null }], { refresh: async () => {} });
    page.bodies.length = 0;
    await undo();
    await settle(20);
    assert.deepEqual(page.bodies, [['PUT', '/schedule/days/2026-10-20', { user_id: 1, main: { shift_type_id: 1, note: 'neu', field_values: { 7: 'ICU' } } }]]);
  });
});

test('holiday or sick asks before field values are dropped and writes nothing on "no"', async () => {
  for (const confirm of [false, true]) {
    await withSchedule({ types: [typeWithField, vacation], confirm, answers: { '/schedule/overrides': { data: overrides } } }, async (page) => {
      await absence.openAbsence({ userId: 1, from: '2026-10-20' });
      // A narrow page shows a sheet, a wide one the right-hand column.
      if (page.opened.length) await page.dialog();
      await page.tap('[data-panel="kind"][data-type-id=""]');
      await page.tap('[data-panel="submit"]');
      assert.equal(page.asks.length, 1, 'asked once');
      assert.match(page.asks[0].question, /schedule\.editor\.loseDetails/);
      assert.equal(page.bodies.length, confirm ? 1 : 0);
    });
  }
});

test('filling the month works from its header buttons: cancel ends it, done saves one bulk request', async () => {
  await withSchedule({ types: [early], path: '/schedule/month', now: '2026-10-14T12:00:00' }, async (page) => {
    const door = page.door;
    await page.tap('[data-action="sv-fill"]');
    assert.equal(door.isFilling(), true);
    await page.tap('[data-fill="cancel"]');
    assert.equal(door.isFilling(), false, 'the header button reaches the fill');

    await page.tap('[data-action="sv-fill"]');
    await page.tap('.sv-fill [data-date="2026-10-21"]');
    assert.equal(page.bodies.length, 0, 'painting writes nothing yet');
    await page.tap('[data-fill="save"]');
    assert.equal(page.bodies.length, 1);
    assert.equal(page.bodies[0][1], '/schedule/overrides/bulk');
    assert.deepEqual(/** @type {any} */ (page.bodies[0][2]).days, [{ date_key: '2026-10-21', shift_type_id: 1 }]);
    assert.equal(door.isFilling(), false);
  });
});

test('a new shift type gets a word, not a letter, as its short code', async () => {
  await withSchedule({ types: [early] }, (page) => {
    const { suggestShortWord } = page.door;
    assert.equal(suggestShortWord('Fruehschicht'), 'Fruehschicht'.replace('schicht', ''));
    assert.equal(suggestShortWord('Night shift'), 'Night');
    assert.equal(suggestShortWord('Urlaub'), 'Urlaub');
    assert.equal(suggestShortWord('24-h duty'), '24');
    assert.equal(suggestShortWord('Bereitschaftsdienst'), '', 'nothing is cut to fit');
  });
});

// Fast taps, failed writes, another device and leaving with something typed.

/** Opens the day sheet and draws it; `type` puts text into one of its inputs. */
async function openSheet(/** @type {any} */ page, over = {}) {
  const { openDaySheet } = await import('../public/pages/schedule/day-sheet.ts');
  await openDaySheet({ userId: 1, dateKey: '2026-10-20', ...over });
  const panel = /** @type {any} */ (await page.dialog());
  return {
    panel,
    type: async (/** @type {string} */ selector, /** @type {string} */ value) => {
      const input = panel.querySelector(selector);
      input.value = value;
      input.dispatchEvent(new Event('input'));
      await settle(20);
    },
  };
}
const answerEntries = (/** @type {any[]} */ entries) => ({ data: { entries, warnings: [] } });
/** PUT /schedule/days/:dateKey as the server answers it: the day, and what was there before. */
function daysWrite(/** @type {any[]} */ rows = [], /** @type {any[]} */ entries = []) {
  return (/** @type {string} */ _method, /** @type {string} */ path) => {
    const row = rows.find((item) => path.endsWith(`/${item.date_key}`));
    const main = row ? { shift_type_id: row.shift_type_id, note: row.note, field_values: { ...row.field_values } } : null;
    return { data: { entries, previous: { user_id: 1, main } } };
  };
}

test('a sheet tap keeps what another device saved since the sheet was opened', async () => {
  const rows = [{ date_key: '2026-10-20', user_id: 1, shift_type_id: 1, note: 'alt', field_values: {} }];
  const held = [entry('2026-10-20', 1, typeWithField, { note: 'alt' })];
  await withSchedule({ width: 390, types: [typeWithField, { ...typeWithField, id: 3, name: 'Spaet' }], answers: { '/schedule/overrides': { data: rows }, '/schedule/entries': answerEntries(held) }, write: daysWrite(rows, held) }, async (page) => {
    await openSheet(page);
    Object.assign(rows[0], { note: 'from the tablet', field_values: { 7: 'ICU' } });
    await page.tap('[data-panel="change"][data-type-id="3"]');
    assert.deepEqual(page.bodies, [['PUT', '/schedule/days/2026-10-20', { user_id: 1, main: { shift_type_id: 3, note: 'from the tablet', field_values: { 7: 'ICU' } } }]]);
  });
});

test('typed text is saved on moving to another day and on closing the sheet', async () => {
  const held = [entry('2026-10-20', 1, typeWithField)];
  for (const leave of ['next', 'close']) {
    await withSchedule({ width: 390, types: [typeWithField], answers: { '/schedule/entries': answerEntries(held) }, write: daysWrite([], held) }, async (page) => {
      const sheet = await openSheet(page);
      await sheet.type('[name="note"]', 'bring the key');
      if (leave === 'next') await page.tap('[data-panel="day-next"]');
      else { page.opened.at(-1).onClose(); await settle(20); }
      assert.deepEqual(page.bodies, [['PUT', '/schedule/days/2026-10-20', { user_id: 1, main: { shift_type_id: 1, note: 'bring the key', field_values: {} } }]], leave);
    });
  }
});

test('a failed chip tap leaves no trace: the next tap sends the value, not an empty one', async () => {
  const held = [entry('2026-10-20', 1, typeWithField)];
  const used = [{ date_key: '2026-10-14', user_id: 1, shift_type_id: 1, note: null, field_values: { 7: '3B' } }];
  let fail = true;
  await withSchedule({
    width: 390,
    types: [typeWithField],
    answers: { '/schedule/entries': answerEntries(held), '/schedule/overrides': { data: used } },
    write: (method, path) => { if (fail) { fail = false; throw new Error('offline'); } return daysWrite([], held)(method, path); },
  }, async (page) => {
    await openSheet(page);
    await page.tap('[data-panel="field"][data-value="3B"]');
    await page.tap('[data-panel="field"][data-value="3B"]');
    assert.equal(page.bodies.length, 2);
    assert.deepEqual(/** @type {any} */ (page.bodies[1][2]).main.field_values, { 7: '3B' });
  });
});

test('holiday or sick: nothing is preselected, fast taps all count and a late answer brings no old choice back', async () => {
  /** @type {Array<() => void>} */
  const waiting = [];
  let hold = false;
  const answers = { '/schedule/entries': () => (hold ? new Promise((resolve) => waiting.push(() => resolve(answerEntries([])))) : answerEntries([])) };
  await withSchedule({ types: [vacation], answers }, async (page) => {
    await absence.openAbsence({ userId: 1 });
    if (page.opened.length) await page.dialog();
    const submit = () => /** @type {any} */ (page.doc.querySelector('[data-panel="submit"]'));
    hold = true;
    await page.tap('[data-panel="day"][data-date="2026-10-20"]');
    await page.tap('[data-panel="day"][data-date="2026-10-23"]');
    for (const answer of waiting.splice(0).reverse()) answer();
    await settle(20);
    assert.ok(submit().hasAttribute('disabled'), 'no kind chosen, nothing to save');
    await page.tap('[data-panel="kind"][data-type-id="2"]');
    assert.equal(page.doc.querySelectorAll('.sv-pick__day.is-picked').length, 4, 'both taps');
    await page.tap('[data-panel="submit"]');
    assert.deepEqual(/** @type {any} */ (page.bodies[0][2]).days.map((/** @type {any} */ day) => day.date_key), ['2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23']);
  });
});

test('filling the month leaves the finger free to scroll over the day cells', async () => {
  const { sheet, elementOf, PHONE } = await import('./css-cascade.js');
  const day = elementOf('<div class="sv-month sv-fill"><div class="sv-month__day"></div></div>', '.sv-month__day');
  assert.equal(sheet('schedule-views.css').value(day, 'touch-action', { env: PHONE }), 'manipulation');
});

test('a shift type without the field says which value goes with the tap', async () => {
  const held = [entry('2026-10-20', 1, typeWithField, { field_values: { 7: '3B' } })];
  const rows = [{ date_key: '2026-10-20', user_id: 1, shift_type_id: 1, note: null, field_values: { 7: '3B' } }];
  await withSchedule({ width: 390, types: [typeWithField, shiftTypeRow({ id: 3, name: 'Spaet' })], answers: { '/schedule/overrides': { data: rows }, '/schedule/entries': answerEntries(held), '/schedule/custom-fields': { data: [{ id: 7, name: 'Station' }] } }, write: daysWrite(rows, held) }, async (page) => {
    await openSheet(page);
    await page.tap('[data-panel="change"][data-type-id="3"]');
    assert.match(String(page.toasts.at(-1)?.[0]), /schedule\.views\.valuesDropped.*Station 3B/);
    assert.ok(page.doc.querySelector('[data-panel="change"]'), 'the sheet stays after a tap');
  });
});

test('filling the month starts with my own, warns from what the server holds now and can be undone', async () => {
  const two = { data: [{ id: 2, display_name: 'Mia' }, { id: 1, display_name: 'Admin' }] };
  let other = false;
  const held = () => (other ? [entry('2026-10-20', 1, typeWithField, { note: 'from the tablet', shift_type_id: 1 })] : [entry('2026-10-20', 1, typeWithField, { shift_type_id: 1 })]);
  const rows = [{ date_key: '2026-10-20', user_id: 1, shift_type_id: 1, note: 'from the tablet', field_values: {} }];
  /** @type {any} */
  let undo = null;
  await withSchedule({ types: [typeWithField], path: '/schedule/month', now: '2026-10-14T12:00:00', confirm: true, answers: { '/schedule/household-members': two, '/schedule/entries': () => answerEntries(held()), '/schedule/overrides': { data: rows } } }, async (page) => {
    window.yuvomi.showToast = (message, type, duration, action) => { undo ??= typeof action === 'function' ? action : action?.onClick; return true; };
    await page.tap('[data-action="sv-fill"]');
    assert.equal(page.doc.querySelector('[data-fill-person="1"]')?.getAttribute('aria-pressed'), 'true', 'my month, not the first in the list');
    other = true;
    await page.tap('[data-brush="clear"]');
    await page.tap('.sv-fill [data-date="2026-10-20"]');
    await page.tap('[data-fill="save"]');
    assert.equal(page.asks.length, 1, 'the note added meanwhile is asked about');
    page.bodies.length = 0;
    await undo();
    await settle(20);
    assert.deepEqual(page.bodies, [['PUT', '/schedule/overrides/bulk', { user_id: 1, clear: [], days: [{ date_key: '2026-10-20', shift_type_id: 1, note: 'from the tablet', field_values: {}, start_time: null, end_time: null, keep_lessons: false }] }]]);
  });
});

test('back to the plan asks about a day whose only value belongs to a field taken off its shift type', async () => {
  // The entry shows nothing; only the stored day names the value.
  const answers = { '/schedule/entries': answerEntries([entry('2026-10-20', 1, typeWithField, { shift_type_id: 1 })]), '/schedule/overrides': { data: [{ date_key: '2026-10-20', user_id: 1, shift_type_id: 1, note: null, field_values: {}, detached_field_values: { 7: 'Mathe' } }] } };
  await withSchedule({ types: [typeWithField], path: '/schedule/month', now: '2026-10-14T12:00:00', confirm: false, answers }, async (page) => {
    await page.tap('[data-action="sv-fill"]');
    await page.tap('[data-brush="clear"]');
    await page.tap('.sv-fill [data-date="2026-10-20"]');
    page.bodies.length = 0;
    await page.tap('[data-fill="save"]');
    assert.equal(page.asks.length, 1);
    assert.deepEqual(page.bodies, [], 'declined: nothing is written');
  });
});

test('the timeline starts at six or an hour before the earliest start; a night from before does not pull it to midnight', () => {
  const night = entry('2026-10-13', 1, times('22:00', '06:00'));
  const early5 = entry('2026-10-14', 2, times('05:30', '13:00'));
  assert.deepEqual(model.timelineHours(days([night, entry('2026-10-14', 2, times('08:00', '16:00'))], [1, 2])), [6, 22]);
  assert.deepEqual(model.timelineHours(days([night, early5], [1, 2])), [4, 22]);
  assert.deepEqual(model.timelineHours(days([night], [1]), 2 * 60), [2, 22], 'the current time is always on it');
});

test('on the timeline a lesson that runs in from the night before opens on the day it belongs to', async () => {
  const lesson = { ...entry('2026-10-13', 1, times('23:00', '08:00')), source: 'plan', plan_id: 4, plan_item_id: 9 };
  await withSchedule({ width: 1280, types: [early], path: '/schedule/day', answers: { '/schedule/entries': answerEntries([lesson, entry('2026-10-14', 1, early)]) } }, async (page) => {
    await page.tap('[data-action="sv-step"][data-direction="next"]');
    await page.tap('[data-action="sv-step"][data-direction="prev"]');
    viewState.ui.date = '2026-10-14';
    const { update } = await import('../public/pages/schedule/index.ts');
    const { renderDay } = await import('../public/pages/schedule/view-day.ts');
    await update({ path: '/schedule/day' });
    const html = renderDay(true);
    assert.match(html, /data-date="2026-10-13" data-lesson="9"/);
    assert.doesNotMatch(html, /data-date="2026-10-14" data-lesson="9"/);
  });
});

test('below the month everyone stands for the chosen day, the filtered person first', async () => {
  const two = { data: [{ id: 1, display_name: 'Admin' }, { id: 2, display_name: 'Sam' }] };
  await withSchedule({ width: 390, types: [early], path: '/schedule/month', answers: { '/schedule/household-members': two, '/schedule/entries': answerEntries([entry('2026-10-14', 1, early), entry('2026-10-14', 2, early)]) } }, async (page) => {
    viewState.ui.filter = [2];
    await page.tap('[data-action="sv-month-day"][data-date="2026-10-14"]');
    const rows = [...page.container.querySelectorAll('.sv-following [data-user]')].map((el) => el.getAttribute('data-user'));
    assert.deepEqual([...new Set(rows)], ['2', '1']);
  });
});

test('a link from outside shows the day without changing the remembered view', async () => {
  await withSchedule({ types: [early], path: '/schedule/week' }, async (_page) => {
    const before = viewState.savedView();
    for (const loc of [window.location, globalThis.location]) { loc.pathname = '/schedule/day'; loc.search = '?visit=1'; }
    const { update } = await import('../public/pages/schedule/index.ts');
    await update({ path: '/schedule/day' });
    await settle(20);
    assert.equal(viewState.savedView(), before);
  });
});

test('the week names the hours per person and the month marks a day changed against the rotation', async () => {
  const held = [entry('2026-10-14', 1, early), entry('2026-10-15', 1, early, { source: 'pattern', pattern_id: 1 })];
  const patterns = [{ id: 1, user_id: 1, name: 'R', is_active: 1, cycle_length: 1, days: [] }];
  const answers = { '/schedule/entries': answerEntries(held), '/schedule/patterns': { data: patterns }, '/schedule/patterns/1/days': { data: [] } };
  await withSchedule({ width: 390, types: [early], path: '/schedule/week', answers }, async (page) => {
    assert.match(page.container.querySelector('.sv-person__hours')?.textContent ?? '', /schedule\.hoursValue\{"value":"16"\}/);
  });
  await withSchedule({ width: 390, types: [early], path: '/schedule/month', answers }, async (page) => {
    assert.ok(page.container.querySelector('.sv-legend'));
    assert.deepEqual([...page.container.querySelectorAll('.sv-month__day.is-changed')].map((el) => el.getAttribute('data-date')), ['2026-10-14']);
  });
});

test('a short window shows the brushes this person uses first, the rest behind one button', async () => {
  const other = shiftTypeRow({ id: 5, name: 'Lesson', short_code: 'L5' });
  const patterns = [{ id: 1, user_id: 1, name: 'R', is_active: 1, cycle_length: 1, days: [{ position: 0, shift_type_id: 1 }] }];
  await withSchedule({ width: 390, types: [other, early], path: '/schedule/month', answers: { '/schedule/patterns': { data: patterns }, '/schedule/patterns/1/days': { data: patterns[0].days } } }, async (page) => {
    await page.tap('[data-action="sv-fill"]');
    const brushes = [...page.container.querySelectorAll('[data-brush]')];
    assert.deepEqual(brushes.map((el) => el.getAttribute('data-brush')), ['free', 'clear', 'type:1', 'type:5']);
    assert.deepEqual(brushes.map((el) => el.classList.contains('sv-brush--more')), [false, false, false, true]);
    await page.tap('[data-all-brushes]');
    assert.ok(page.container.querySelector('.sv-fill__brushes.is-all'));
  });
});

// --- the free ones in one line, the head, the month texts, the wide week ----------------------------

const five = { data: ['Admin', 'Sam', 'Mia', 'Ben', 'Lea'].map((display_name, i) => ({ id: i + 1, display_name })) };
const rows = (/** @type {any} */ data) => ({ '/schedule/household-members': five, '/schedule/entries': { data: { entries: data, warnings: [] } } });
const drawn = async (/** @type {any} */ html) => (await import('./css-cascade.js')).parseHtml(html);
const select = async (/** @type {any} */ html, /** @type {string} */ selector) => (await import('./css-cascade.js')).select(await drawn(html), selector);

test('people with nothing stand in one line: no row in the day, no column on the timeline, none in the week', async () => {
  await withSchedule({ width: 390, types: [early], path: '/schedule/day', answers: rows([entry('2026-10-14', 1, early)]) }, async () => {
    const { renderDay, dayCardHtml } = await import('../public/pages/schedule/view-day.ts');
    const { renderWeek } = await import('../public/pages/schedule/view-week.ts');
    viewState.ui.date = '2026-10-14';
    viewState.ui.filter = null;
    viewState.ui.dayMode = 'list';
    const list = renderDay(false);
    assert.equal((await select(list, '.sv-freeline__one[data-date="2026-10-14"]')).length, 4);
    assert.equal((await select(list, '.sv-list .sv-row')).filter((el) => el.getAttribute('data-date') === '2026-10-14').length, 1);
    viewState.ui.dayMode = 'timeline';
    assert.equal((await select(renderDay(false), '.sv-col')).length, 1);
    viewState.ui.date = '2026-10-18';
    const empty = renderDay(false);
    assert.equal((await select(empty, '.sv-timeline')).length, 0, 'everyone free: no empty timeline');
    assert.equal((await select(empty, '.sv-freeline__one')).length, 5);
    viewState.ui.date = '2026-10-14';
    for (const wide of [false, true]) {
      const week = renderWeek(wide);
      assert.equal((await select(week, '.sv-freeline__one')).length, 4, `wide ${wide}`);
      assert.equal((await select(week, '.sv-week .sv-cell[data-user="2"]')).length, 0, `wide ${wide}`);
      assert.match(week, wide ? /schedule\.views\.weekFree/ : /schedule\.views\.freeLabel/);
    }
    viewState.ui.filter = [2];
    assert.equal((await select(renderWeek(false), '.sv-week .sv-cell[data-user="2"]')).length, 7, 'the one chosen person keeps the column');
    assert.equal((await select(dayCardHtml('2026-10-14', [2]), '.sv-row')).length, 1);
  });
});

test('everyone shown reads as one word in the head, a selection keeps the faces', async () => {
  await withSchedule({ width: 390, types: [early], path: '/schedule/day', answers: rows([]) }, async (page) => {
    assert.equal(page.container.querySelector('.sv-people__all')?.textContent, 'schedule.views.everyone');
  });
});

test('the month says from when a night leaves the day free and explains the holiday mark below the grid', async () => {
  await withSchedule({ width: 390, types: [early], path: '/schedule/month', answers: rows([entry('2026-10-13', 1, times('22:00', '08:00'))]) }, async () => {
    const { renderMonth } = await import('../public/pages/schedule/view-month.ts');
    viewState.ui.date = '2026-10-14';
    viewState.ui.filter = [1];
    viewState.ui.holidays = [{ name: 'Herbstferien', start_date: '2026-10-19', end_date: '2026-10-30', color: '#22c55e' }];
    const html = renderMonth(false);
    assert.match(html, /sv-month__cont">schedule\.views\.freeAfter\{&quot;time&quot;:&quot;8&quot;\}/);
    assert.equal((await select(html, '.sv-legend__key--holiday')).length, 1);
    assert.match(html, /Herbstferien [^<]*19[^<]*30/);
    assert.equal((await select(renderMonth(true), '.sv-legend__key--holiday')).length, 0, 'a wide cell names the holiday itself');
  });
});

test('the wide week draws a holiday as one bar over its days and names a further entry in full', async () => {
  const club = shiftTypeRow({ id: 9, name: 'Handball', short_code: 'V.', start_time: '16:00', end_time: '17:30' });
  const data = [entry('2026-10-14', 1, early), entry('2026-10-14', 1, club, { source: 'plan', plan_id: 3, plan_item_id: 4, plan: { name: 'Verein', category: 'club', kind: 'own' } }), entry('2026-10-12', 1, times('22:00', '06:00'))];
  await withSchedule({ width: 1280, types: [early], path: '/schedule/week', answers: rows(data) }, async () => {
    const { renderWeek } = await import('../public/pages/schedule/view-week.ts');
    viewState.ui.date = '2026-10-14';
    viewState.ui.filter = null;
    viewState.ui.holidays = [
      { name: 'Herbstferien', start_date: '2026-10-12', end_date: '2026-10-18', color: '#22c55e' },
      { name: 'Feiertag', start_date: '2026-10-14', end_date: '2026-10-14', color: '#ef4444' },
    ];
    const html = renderWeek(true);
    const bars = await select(html, '.sv-week__bars');
    assert.equal(bars.length, 2, 'the public holiday inside has its own row');
    assert.equal((await select(html, '.sv-week__bars td[colspan="7"]')).length, 1);
    assert.equal((await select(html, '.sv-week thead th .sv-holiday')).length, 0);
    assert.equal((await select(html, '.sv-cell__more-name'))[0]?.textContent.replace(/\u00ad/g, ''), 'Handball');
    assert.match(html, /sv-cell__cont">schedule\.views\.fromTime/);
  });
});

test('a room stands at the right edge of its lesson and the holiday key is as wide as a mark', async () => {
  const { sheet, elementOf } = await import('./css-cascade.js');
  const css = sheet('schedule-views.css');
  assert.equal(css.value(elementOf('<span class="sv-lesson__meta">R3</span>', '.sv-lesson__meta'), 'margin-inline-start'), 'auto');
  assert.ok(css.value(elementOf('<span class="sv-legend__key sv-legend__key--holiday"></span>', '.sv-legend__key--holiday'), 'inline-size'));
});

test('a link can name the day it opens', async () => {
  await withSchedule({ types: [early], path: '/schedule/day?date=2026-11-02&visit=1' }, async () => {
    assert.equal(viewState.ui.date, '2026-11-02');
  });
});

test('a line of a rotation opens the day, only a plan lesson opens itself', async () => {
  const lessonType = (/** @type {number} */ id, /** @type {string} */ name, /** @type {string} */ start_time, /** @type {string} */ end_time) => shiftTypeRow({ id, name, short_code: '', start_time, end_time });
  const rotation = [entry('2026-10-14', 1, lessonType(11, 'Mathe', '08:00', '08:45'), { source: 'pattern', pattern_id: 1, pattern_day_id: 1 }), entry('2026-10-14', 1, lessonType(12, 'Bio', '09:00', '09:45'), { source: 'pattern', pattern_id: 1, pattern_day_id: 2 })];
  await withSchedule({ width: 390, types: [early], path: '/schedule/day', answers: { '/schedule/entries': { data: { entries: rotation, warnings: [] } } } }, async (page) => {
    viewState.ui.date = '2026-10-14';
    viewState.ui.dayMode = 'list';
    const lines = page.container.querySelectorAll('.sv-lesson');
    assert.equal(lines.length, 2);
    assert.deepEqual([...lines].map((line) => line.getAttribute('data-lesson')), [null, null]);
    await page.tap('.sv-lesson');
    assert.equal((await page.dialog()).querySelector('.day-sheet')?.getAttribute('data-date'), '2026-10-14');
    assert.doesNotMatch((await page.dialog()).textContent, /schedule\.plans\.lessonGone/);
  });
});

test('only a day that exists opens from the address, and it leaves the address on paging on', async () => {
  for (const bad of ['2027-02-30', '2026-13-45', '0000-00-00', '9999-12-31']) {
    await withSchedule({ types: [early], path: `/schedule/day?date=${bad}` }, async () => { assert.equal(viewState.ui.date, '2026-10-14', bad); });
  }
  await withSchedule({ types: [early], path: '/schedule/day?date=2026-11-02&visit=1' }, async (page) => {
    const written = /** @type {string[]} */ ([]);
    history.replaceState = (_state, _title, url) => { written.push(String(url)); };
    await page.tap('[data-action="sv-step"][data-direction="next"]');
    assert.equal(written.at(-1), '/schedule/day?visit=1');
  });
});

test('an all-free week keeps its holidays above the line', async () => {
  await withSchedule({ width: 390, types: [early], path: '/schedule/week', answers: rows([]) }, async () => {
    const { renderWeek } = await import('../public/pages/schedule/view-week.ts');
    viewState.ui.date = '2026-10-14';
    viewState.ui.filter = null;
    viewState.ui.holidays = [{ name: 'Herbstferien', start_date: '2026-10-12', end_date: '2026-10-18', color: '#22c55e' }];
    for (const wide of [false, true]) {
      const html = renderWeek(wide);
      assert.equal((await select(html, '.sv-week')).length, 0);
      assert.equal((await select(html, '.sv-holidays--week .sv-holiday')).length, 1, `wide ${wide}`);
    }
  });
});

test('a cancelled school day beside another entry is struck and says so in the day list', async () => {
  const plan = (/** @type {number} */ id, /** @type {string} */ category) => ({ source: 'plan', plan_id: id, plan_item_id: id, plan: { name: category, category, kind: category === 'school' ? 'timetable' : 'own' } });
  const data = [entry('2026-10-14', 1, times('08:00', '13:20'), { ...plan(1, 'school'), cancelled: true }), entry('2026-10-14', 1, times('16:00', '17:30'), plan(2, 'club'))];
  await withSchedule({ width: 390, types: [early], path: '/schedule/day', answers: rows(data) }, async () => {
    const { dayCardHtml } = await import('../public/pages/schedule/view-day.ts');
    const [line] = await select(dayCardHtml('2026-10-14', [1]), '.sv-line.is-cancelled');
    assert.match(line?.textContent ?? '', /schedule\.plans\.cancelled/);
  });
});
