/**
 * Modul: Plan-Editor - Speichern, Abbrechen, Konflikt, Ruecknahme und Doppeltipp der Plan-Seiten.
 * Zweck: Gemessen wird, was ein Tipp an die API schickt und was mit der Eingabe geschieht: die Revision, die Frage
 *        "ab wann", der 409 (nichts geht verloren, fremde Aenderungen bleiben), die Ruecknahme und ein Schreiben
 *        je Zeit. Dazu die reinen Regeln des Zusammenfuehrens und des Stundenrasters.
 * Ausfuehren: npm run test:schedule-plan-editor
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withSchedule, deferred, shiftTypeRow } from './schedule-harness.js';
import { settle } from './overview-harness/stage.js';
import { PHONE, elementOf, sheet } from './css-cascade.js';

const model = await import('../public/pages/schedule/plan-model.ts');
const merge = await import('../public/pages/schedule/plan-merge.ts');
const guard = await import('../public/utils/leave-guard.ts');
const { addLocalDays } = await import('../public/shared/date.ts');
const shell = () => import('../public/pages/schedule/index.ts');

// The first import of the page registers the shell's own navigation over the harness's: get that over with.
await withSchedule({ answers: {} }, () => {});

const item = (/** @type {Record<string, unknown>} */ over) => ({
  week_index: null, weekday: 1, date: null, period: null, start_time: '08:00', end_time: '16:00', subject_id: null,
  title: 'Office', label: null, room: null, teacher: null, color: null, ...over,
});
/** A running plan of own times, as GET /schedule/plans answers it. */
const plan = (/** @type {Record<string, unknown>} */ over = {}) => ({
  id: 5, revision: 3, series_id: 5, user_id: 1, name: 'Office', category: 'work', kind: 'times', weeks: 1,
  anchor_date: '2026-10-05', valid_from: null, valid_until: null, active: true, only_without_others: false,
  pause_school_holidays: false, pause_public_holidays: true, counts_as_work: true, periods: [], blocks: [],
  items: [item({ id: 31, weekday: 1 }), item({ id: 32, weekday: 2 })], ...over,
});

const conflict = (/** @type {any} */ current, series = [current]) => Object.assign(new Error('changed'), {
  status: 409, data: { reason: 'schedule_plan_changed', data: { plan: current, series } },
});

/** The editor opened on the stored plan, as after a tap in the list. */
async function editing(/** @type {any} */ options, /** @type {(page: any) => unknown} */ fn) {
  const { answers = {}, stored = plan(), ...rest } = options;
  // A phone: the sheets are dialogs.
  return withSchedule({ path: '/schedule/plans', width: 390, // a phone unless the case says otherwise
    answers: { '/schedule/plans': { data: [stored] }, '/schedule/subjects': { data: [] }, ...answers }, ...rest }, async (page) => {
    await settle(20);
    await page.tap('[data-action="plan-open"]');
    await settle(20);
    assert.equal(page.navigated.at(-1), '/schedule/plan');
    await (await shell()).update({ path: '/schedule/plan' });
    await settle(20);
    await fn(page);
  });
}

const nameField = (/** @type {any} */ page) => page.container.querySelector('[name="plan-name"]');
async function rename(/** @type {any} */ page, /** @type {string} */ value) {
  const input = nameField(page);
  input.value = value;
  input.dispatchEvent(new globalThis.Event('change', { bubbles: true }));
  await settle(10);
}
/** Changes the end of the first appointment through its sheet. */
async function endAt(/** @type {any} */ page, /** @type {string} */ value) {
  await page.tap('[data-action="plan-item"][data-index="0"]');
  await page.dialog();
  page.doc.querySelector('.sv-panel [name="end"]').value = value;
  await page.tap('[data-panel="apply"]');
}
const writes = (/** @type {any} */ page) => page.bodies.map((/** @type {any[]} */ [method, path]) => `${method} ${path}`);

test('a saved plan sends the revision it read; a second tap while it writes sends nothing', async () => {
  const answer = deferred();
  await editing({ write: () => answer.promise }, async (page) => {
    await rename(page, 'Studio');
    await page.tap('[data-action="plan-done"]');
    await page.tap('[data-action="plan-done"]');
    assert.deepEqual(writes(page), ['PUT /schedule/plans/5']);
    assert.equal(page.bodies[0][2].revision, 3);
    assert.equal(page.bodies[0][2].name, 'Studio');
    assert.deepEqual(page.bodies[0][2].items.map((/** @type {any} */ i) => i.id), [31, 32], 'an item without its id would be deleted');
    answer.resolve({ data: plan({ name: 'Studio', revision: 4 }), ended_plan: null, dropped_day_changes: 0 });
    await settle(30);
    assert.equal(page.navigated.at(-1), '/schedule/plans');
  });
});

test('leaving with changes asks, and "no" keeps them; unchanged, nothing is asked or written', async () => {
  await editing({ confirm: false }, async () => {
    assert.equal(await guard.mayLeave('/calendar'), true, 'nothing to lose yet');
  });
  await editing({ confirm: false }, async (page) => {
    await rename(page, 'Studio');
    const before = page.navigated.length;
    await page.tap('[data-action="plan-cancel"]');
    assert.equal(page.confirms.length, 1);
    assert.equal(page.navigated.length, before, 'stays');
    assert.equal(await guard.mayLeave('/calendar'), false, 'every other way out asks too');
    assert.equal(nameField(page).value, 'Studio');
  });
  await editing({}, async (page) => {
    await page.tap('[data-action="plan-done"]');
    assert.equal(page.confirms.length, 0);
    assert.deepEqual(writes(page), []);
    assert.equal(page.navigated.at(-1), '/schedule/plans');
  });
});

test('a 409 keeps the input, shows both changes, and applying mine leaves theirs standing', async () => {
  const theirs = plan({ revision: 7, items: [item({ id: 31, weekday: 1, room: 'B2' }), item({ id: 32, weekday: 2 }), item({ id: 40, weekday: 3 })] });
  let calls = 0;
  const write = () => {
    calls += 1;
    if (calls === 1) throw conflict(theirs);
    return { data: { ...theirs, name: 'Studio', revision: 8 }, ended_plan: null, dropped_day_changes: 0 };
  };
  await editing({ write }, async (page) => {
    await rename(page, 'Studio');
    await page.tap('[data-action="plan-done"]');
    const sheet = await page.dialog();
    assert.match(sheet.textContent, /schedule\.plans\.theirChanges/);
    assert.match(sheet.textContent, /schedule\.plans\.myChanges/);
    assert.match(sheet.textContent, /B2/);
    await page.tap('[data-panel="back"]');
    assert.equal(nameField(page).value, 'Studio', 'closing the question loses nothing');
    assert.equal(calls, 1);
    calls = 0;
    await page.tap('[data-action="plan-done"]');
    await page.dialog();
    await page.tap('[data-panel="mine"]');
    const sent = page.bodies.at(-1)[2];
    assert.equal(sent.revision, 7);
    assert.equal(sent.name, 'Studio');
    assert.deepEqual(sent.items.map((/** @type {any} */ i) => [i.id, i.room ?? null]), [[31, 'B2'], [32, null], [40, null]], 'their lesson and room survive');
  });
});

test('a change to the times of a running plan asks from when; undoing the split says what it loses and restores', async () => {
  const made = plan({ id: 9, revision: 1, valid_from: '2026-10-12' });
  const ended = plan({ revision: 4, valid_until: '2026-10-11' });
  const write = (/** @type {string} */ method, /** @type {string} */ path, /** @type {any} */ body) =>
    (body?.effective_from ? { data: made, ended_plan: ended, dropped_day_changes: 0 } : { data: {} });
  await editing({ write }, async (page) => {
    await endAt(page, '14:00');
    await page.tap('[data-action="plan-done"]');
    await page.dialog();
    assert.deepEqual(writes(page), [], 'nothing before the answer');
    await page.tap('[data-panel="from"][data-from="2026-10-12"]');
    assert.equal(page.bodies[0][2].effective_from, '2026-10-12');
    const [message, , , undo] = page.toasts.at(-1);
    assert.match(String(message), /schedule\.plans\.savedFrom/, 'the offer names the loss');
    await undo();
    await settle(20);
    assert.deepEqual(writes(page).slice(1), ['DELETE /schedule/plans/9?revision=1', 'PUT /schedule/plans/5']);
    assert.deepEqual(page.bodies.at(-1)[2], { revision: 4, valid_until: null });
  });
});

test('mergePlan: only what both changed is decided for mine', () => {
  const before = plan();
  const current = plan({ revision: 4, name: 'Theirs', counts_as_work: false, items: [item({ id: 31, weekday: 1, room: 'B2' }), item({ id: 33, weekday: 4 })] });
  const draft = plan({ name: 'Mine', items: [item({ id: 31, weekday: 1 }), item({ id: 32, weekday: 2, end_time: '12:00' }), item({ weekday: 4, title: 'Lab' })] });
  const out = merge.mergePlan(/** @type {any} */ (before), /** @type {any} */ (current), /** @type {any} */ (draft));
  assert.equal(out.name, 'Mine');
  assert.equal(out.counts_as_work, false, 'their switch stays');
  assert.equal(out.revision, 4);
  assert.deepEqual(out.items.map((i) => [i.id, i.title, i.room, i.end_time]), [
    [31, 'Office', 'B2', '16:00'],
    [undefined, 'Office', null, '12:00'],
    [undefined, 'Lab', null, '16:00'],
  ], 'what they removed and I changed comes back; my new lesson replaces theirs in the same place');
});

test('the lesson grid: another subject takes its own room; a single week splits off and keeps the id', () => {
  const grid = plan({ kind: 'timetable', weeks: 2, items: [item({ id: 31, start_time: null, end_time: null, period: 1, title: null, subject_id: 1, room: 'Aula' })] });
  const out = model.setCell(/** @type {any} */ (grid), 1, 1, 1, 2);
  assert.deepEqual(out.items.map((i) => [i.id, i.week_index, i.subject_id, i.room]), [[31, 0, 1, 'Aula'], [undefined, 1, 2, null]]);
  assert.deepEqual(model.setCell(out, 0, 1, 1, null).items.map((i) => i.week_index), [1]);
});

test('a pause without holidays in the household says so and links to the setting', async () => {
  await editing({}, async (page) => {
    assert.ok(page.container.querySelector('[data-action="plan-holiday-settings"]'));
  });
  await editing({ answers: { '/preferences': { data: { holiday_country: 'DE', holiday_show_public: true } } } }, async (page) => {
    assert.ok(!page.container.querySelector('[data-action="plan-holiday-settings"]'));
  });
});

test('in the column, the next cell takes over the picker: it is not left empty', async () => {
  const stored = plan({ kind: 'timetable', periods: [{ number: 1, start_time: '08:00', end_time: '08:45' }], items: [] });
  const subjects = { data: [{ id: 1, user_id: 1, name: 'Maths', short_name: null, room: 'R1', teacher: null, color: null }] };
  await editing({ stored, width: 1440, answers: { '/schedule/subjects': subjects } }, async (page) => {
    await page.tap('[data-action="plan-cell"][data-day="1"]');
    await page.tap('[data-action="plan-cell"][data-day="2"]');
    const column = page.container.querySelector('.sv-rail');
    assert.ok(column.querySelector('[data-panel="subject"][data-id="1"]'), 'the picker of the second cell is drawn');
    await page.tap('[data-panel="subject"][data-id="1"]');
    // The lesson was free: with its subject the picker moves on to the next one.
    assert.equal(page.container.querySelector('[data-action="plan-cell"][data-day="3"]').getAttribute('aria-pressed'), 'true');
    assert.match(page.container.querySelector('[data-action="plan-cell"][data-day="2"]').textContent, /Maths/);
  });
});

const state = () => import('../public/pages/schedule/month-editor-state.ts');
const editorPage = () => import('../public/pages/schedule/plan-editor.ts');

const grid = (/** @type {Record<string, unknown>} */ over = {}) => plan({
  name: 'Class', category: 'school', kind: 'timetable', weeks: 2, periods: [{ number: 1, start_time: '08:00', end_time: '08:45' }],
  items: [item({ id: 31, start_time: null, end_time: null, period: 1, title: 'Art', week_index: 0 }), item({ id: 32, start_time: null, end_time: null, period: 1, title: 'Latin', week_index: 1 })],
  ...over,
});

test('a reader can look at a plan and change nothing', async () => {
  await editing({ access: 'read', stored: grid() }, async (page) => {
    assert.ok(!page.container.querySelector('[data-action="plan-done"]'));
    for (const selector of ['[data-action="plan-cell"]', '[data-action="plan-repeat"]', '[data-action="plan-validity"]', '[data-action="plan-times"]', '[name="plan-name"]']) {
      assert.ok(page.container.querySelector(selector).disabled, `${selector} is locked`);
    }
    assert.ok(!page.container.querySelector('[data-action="plan-shift-weeks"]'));
    assert.ok(!page.container.querySelector('[data-action="plan-delete"]'));
    await (await editorPage()).view.testApi.save();
    assert.deepEqual(writes(page), []);
  });
});

test('"swap" moves the week the plan starts counting from', async () => {
  await editing({ stored: grid(), write: () => ({ data: grid({ revision: 4 }) }) }, async (page) => {
    await page.tap('[data-action="plan-shift-weeks"]');
    await page.tap('[data-action="plan-done"]');
    await page.dialog();
    await page.tap('[data-panel="from"][data-from=""]');
    assert.equal(page.bodies[0][2].anchor_date, '2026-09-28', 'one week earlier, so A and B change places');
  });
});

test('fewer weeks say how many lessons go, one week too', async () => {
  assert.equal(model.itemsBeyondWeeks(/** @type {any} */ (grid()), 1), 1);
  await editing({ stored: grid() }, async (page) => {
    await page.tap('[data-action="plan-repeat"]');
    await page.dialog();
    await page.tap('[data-panel="weeks"][data-weeks="1"]');
    assert.match(page.doc.querySelector('.sv-panel').textContent, /schedule\.plans\.dropsLessons/);
  });
});

test('a plan in two parts is one card, and a change asks where it goes and reaches both', async () => {
  const first = grid({ weeks: 1, valid_until: '2026-10-25', items: [item({ id: 31, start_time: null, end_time: null, period: 1, title: 'Art' })] });
  const second = grid({ id: 6, series_id: 5, revision: 1, weeks: 1, valid_from: '2026-10-26', items: [item({ id: 41, start_time: null, end_time: null, period: 1, title: 'Art' })] });
  const write = (/** @type {string} */ method, /** @type {string} */ path, /** @type {any} */ body) => ({ data: { ...(path.endsWith('/6') ? second : first), revision: body.revision + 1 } });
  await editing({ stored: first, write, answers: { '/schedule/plans': { data: [first, second] } } }, async (page) => {
    await page.tap('[data-action="plan-cell"][data-day="1"]');
    await page.dialog();
    await page.tap('[data-panel="subject"][data-id=""]');
    await page.tap('[data-action="plan-done"]');
    const sheet = await page.dialog();
    assert.match(sheet.textContent, /schedule\.plans\.scopeHint/, 'says so before saving');
    assert.deepEqual(writes(page), []);
    await page.tap('[data-scope="onward"][data-from="2026-10-12"]');
    await settle(30);
    assert.deepEqual(writes(page), ['PUT /schedule/plans/5', 'PUT /schedule/plans/6']);
    assert.deepEqual(page.bodies[1][2].items, [], 'the same lesson goes in the later part, though it has another id');
  });
  await withSchedule({ path: '/schedule/plans', answers: { '/schedule/plans': { data: [first, second] }, '/schedule/subjects': { data: [] } } }, async (page) => {
    await settle(30);
    assert.equal(page.container.querySelectorAll('[data-plan-active]').length, 1);
    assert.match(String(page.container.querySelector('.sp-card')?.textContent), /schedule\.plans\.changedFrom/);
    const input = /** @type {any} */ (page.container.querySelector('[data-plan-active]'));
    input.checked = false;
    input.dispatchEvent(new globalThis.Event('change', { bubbles: true }));
    await settle(40);
    assert.deepEqual(writes(page), ['PUT /schedule/plans/5', 'PUT /schedule/plans/6'], 'the switch reaches every part');
  });
});

test('an unsaved draft outlives the page, is offered again and is gone once thrown away', async () => {
  await editing({}, async (page) => {
    await rename(page, 'Studio');
    // The phone closed the tab: the editor's memory is gone, the storage is not.
    (await editorPage()).view.reset?.();
    await page.revisit('/schedule/plans');
    await settle(20);
    await page.tap('[data-action="plan-draft"]');
    assert.equal(page.navigated.at(-1), '/schedule/plan');
    await (await shell()).update({ path: '/schedule/plan' });
    await settle(20);
    assert.equal(nameField(page).value, 'Studio');
    await page.tap('[data-action="plan-cancel"]');
    // Asked, not dropped. (Drawing twice into one container wires the tap twice here; the router never does.)
    assert.equal(page.asks.at(-1)?.opts.detail, 'schedule.plans.discardDetail');
    assert.equal([.../** @type {any} */ (globalThis.localStorage).map.keys()].filter((key) => key.startsWith('yuvomi-plan-draft')).length, 0);
  });
});

test('a sheet with typed input asks before it goes; untouched it does not', async () => {
  await editing({}, async (page) => {
    await page.tap('[data-action="plan-item"][data-index="-1"]');
    await page.dialog();
    const options = /** @type {any} */ (page.opened.at(-1));
    assert.equal(await options.beforeClose(), true);
    assert.equal(page.confirms.length, 0);
    const title = page.doc.querySelector('.sv-panel [name="title"]');
    title.value = 'Exam';
    title.dispatchEvent(new globalThis.Event('input', { bubbles: true }));
    await options.beforeClose();
    assert.equal(page.confirms.length, 1);
  });
});

test('undoing a conversion removes the plan, switches the rotation on and takes the new subjects along', async () => {
  const day = (/** @type {number} */ id, /** @type {number} */ type) => ({ id, position: 0, shift_type_id: type, field_values: {} });
  const patterns = [{ id: 7, user_id: 1, name: 'Timetable', cycle_length: 7, anchor_date: '2026-10-05', is_active: 1, days: [day(1, 1), day(2, 2)] }];
  const made = plan({ id: 11, revision: 1, source_pattern_id: 7 });
  let converted = false;
  const write = (/** @type {string} */ _method, /** @type {string} */ path, /** @type {any} */ body) => {
    if (!path.endsWith('/convert')) return { data: {} };
    if (body.dry_run) return { data: { plan: { items: [] }, fields: [], mapping: {}, subjects: ['Art'], skipped: 0, revealed_pattern_ids: [] } };
    converted = true;
    return { data: { plan: made, created_subject_ids: [77] } };
  };
  const answers = {
    '/schedule/plans': { data: [] }, '/schedule/patterns': { data: patterns }, '/schedule/patterns/7/days': { data: patterns[0].days },
    // Somebody else added a subject while the list was open: it is not the conversion's.
    '/schedule/subjects': () => ({ data: converted ? [{ id: 77, user_id: 1, name: 'Art', color: '#000000' }, { id: 78, user_id: 1, name: 'Chemistry', color: null }] : [] }),
  };
  await withSchedule({ path: '/schedule/plans', width: 390, write, answers }, async (page) => {
    await settle(30);
    await page.tap('[data-action="plan-convert"]');
    await page.dialog();
    await page.tap('[data-panel="convert"]');
    await settle(40);
    assert.ok(writes(page).includes('PUT /schedule/subjects/77'), 'a new subject gets a colour of its own');
    const before = page.bodies.length;
    const [, , , undo] = /** @type {any[]} */ (page.toasts.at(-1));
    await undo();
    await settle(40);
    assert.deepEqual(writes(page).slice(before), ['DELETE /schedule/plans/11?revision=1', 'PUT /schedule/patterns/7', 'DELETE /schedule/subjects/77?only_unused=1']);
    assert.ok(!writes(page).some((/** @type {string} */ line) => line.includes('/subjects/78')), 'the other one is neither recoloured nor deleted');
  });
});

test('month fill: a shift on a day with lessons asks, keeps them when told to, and writes nothing when closed', async () => {
  const early = shiftTypeRow();
  const lessonEntry = { date_key: '2026-10-21', user_id: 1, source: 'plan', plan_id: 4, shift_type_id: null, cancelled: false, plan: { name: 'Lecture', category: 'university', kind: 'times' }, shift_type: { id: null, name: 'Statistics', start_time: '10:00', end_time: '11:00', fields: [] }, field_values: {} };
  const answers = { '/schedule/entries': { data: { entries: [lessonEntry], warnings: [] } } };
  const filled = async (/** @type {any} */ page, /** @type {string | null} */ answer) => {
    await page.tap('[data-action="sv-fill"]');
    await page.tap('[data-brush="type:1"]');
    await page.tap('.sv-fill [data-date="2026-10-21"]');
    await page.tap('[data-fill="save"]');
    await settle(30);
    const asked = await page.dialog();
    assert.match(asked.textContent, /schedule\.plans\.lessonsQuestion/);
    assert.deepEqual(writes(page), [], 'nothing before the answer');
    if (answer === null) /** @type {any} */ (page.opened.at(-1)).onClose();
    else await page.tap(`[data-lessons="${answer}"]`);
    await settle(30);
  };
  for (const [answer, keep] of /** @type {const} */ ([['keep', true], ['replace', false]])) {
    await withSchedule({ width: 390, types: [early], path: '/schedule/month', answers }, async (page) => {
      await filled(page, answer);
      assert.deepEqual(/** @type {any} */ (page.bodies[0][2]).days, [{ date_key: '2026-10-21', shift_type_id: 1, keep_lessons: keep }]);
    });
  }
  await withSchedule({ width: 390, types: [early], path: '/schedule/month', answers }, async (page) => {
    await filled(page, null);
    assert.deepEqual(writes(page), []);
  });
  const S = await state();
  const st = S.createEditorState();
  S.setBaseline(st, 1, S.buildBaseline(/** @type {any} */ ([lessonEntry]), ['2026-10-21', '2026-10-22']));
  S.applyValue(st, 1, '2026-10-22', 'type:1');
  assert.deepEqual(S.lessonDays(st), [], 'a day without lessons asks nothing');
});

test('copying week A keeps a lesson\'s own room; the usual room, picked again, is not stored as an own one', async () => {
  const source = grid({ items: [item({ id: 31, start_time: null, end_time: null, period: 1, title: null, subject_id: 1, room: 'Aula', week_index: 0 })] });
  assert.deepEqual(model.copyWeekA(/** @type {any} */ (source), 1).items.map((i) => [i.week_index, i.room]), [[0, 'Aula'], [1, 'Aula']]);
  const subjects = { data: [{ id: 1, user_id: 1, name: 'Maths', short_name: null, room: 'R1', teacher: null, color: null }] };
  await editing({ stored: grid({ weeks: 1, items: [{ ...source.items[0], week_index: null }] }), answers: { '/schedule/subjects': subjects }, write: () => ({ data: grid() }) }, async (page) => {
    await page.tap('[data-action="plan-cell"][data-day="1"]');
    await page.dialog();
    await page.tap('[data-panel="room"][data-room="R1"]');
    await page.tap('[data-action="plan-done"]');
    await page.dialog();
    await page.tap('[data-panel="from"][data-from=""]');
    assert.equal(page.bodies[0][2].items[0].room, undefined, 'it follows the subject from now on');
  });
});

test('new lesson times of a running plan ask from when, and the list\'s switch sends the revision', async () => {
  const running = grid({ weeks: 1, items: [item({ id: 31, start_time: null, end_time: null, period: 1, title: 'Art' })] });
  assert.equal(model.needsFrom(/** @type {any} */ (running), /** @type {any} */ (model.setPeriods(/** @type {any} */ (running), [{ number: 1, start_time: '07:45', end_time: '08:30' }])), '2026-10-14'), true);
  await withSchedule({ path: '/schedule/plans', answers: { '/schedule/plans': { data: [plan()] }, '/schedule/subjects': { data: [] } } }, async (page) => {
    await settle(30);
    const input = /** @type {any} */ (page.container.querySelector('[data-plan-active]'));
    input.checked = false;
    input.dispatchEvent(new globalThis.Event('change', { bubbles: true }));
    await settle(40);
    assert.deepEqual(page.bodies[0][2], { revision: 3, active: false });
  });
});

test('copying another person\'s subjects takes each name once', async () => {
  const subject = (/** @type {number} */ id, /** @type {number} */ user_id, /** @type {string} */ name) => ({ id, user_id, name, short_name: null, room: null, teacher: null, color: null });
  const store = await import('../public/pages/schedule/plan-store.ts');
  let next = 10;
  const write = (/** @type {string} */ _m, /** @type {string} */ _p, /** @type {any} */ body) => ({ data: subject(next++, body.user_id, body.name) });
  await withSchedule({ write }, async (page) => {
    store.planData.subjects = [subject(1, 2, 'Maths'), subject(2, 2, 'Art'), subject(3, 1, 'maths ')];
    assert.equal(await store.copySubjects(2, 1), 1);
    assert.equal(await store.copySubjects(2, 1), 0, 'a second tap makes no doubles');
    assert.equal(page.bodies.length, 1);
    store.resetPlanData();
  });
});

test('a fortnightly appointment keeps its week, and "every 2 weeks" waits for "Apply"', async () => {
  await editing({ write: () => ({ data: plan() }) }, async (page) => {
    await page.tap('[data-action="plan-item"][data-index="-1"]');
    await page.dialog();
    await page.tap('[data-panel="when"][data-when="second"]');
    assert.match(page.container.querySelector('[data-action="plan-repeat"]').textContent, /everyWeek/, 'the plan is untouched');
    const field = (/** @type {string} */ name, /** @type {string} */ value) => { page.doc.querySelector(`.sv-panel [name="${name}"]`).value = value; };
    field('title', 'Lab'); field('start', '10:00'); field('end', '12:00');
    await page.tap('[data-panel="weekday"][data-day="3"]');
    await page.tap('[data-panel="apply"]');
    await page.tap('[data-action="plan-done"]');
    await page.dialog();
    await page.tap('[data-panel="from"][data-from=""]');
    const sent = page.bodies[0][2];
    assert.equal(sent.weeks, 2);
    assert.equal(sent.items.find((/** @type {any} */ i) => i.title === 'Lab').week_index, model.weekIndexOf({ weeks: 2, anchor_date: sent.anchor_date }, '2026-10-14'));
  });
});

test('two lessons of one day stay two in the calendar', async () => {
  const { renderScheduleChip } = await import('../public/pages/calendar/overlays.ts');
  const key = (/** @type {number} */ plan_item_id) => renderScheduleChip(/** @type {any} */ ({
    source: 'plan', plan_id: 4, plan_item_id, user_id: 1, date_key: '2026-10-14', date: '2026-10-14',
    shift_type: { id: null, name: 'Maths', short_code: null, color: '#336699', start_time: '08:00', end_time: '08:45' },
  }), 'allday-holiday', { clickable: true }).match(/data-schedule-key="([^"]+)"/)?.[1];
  assert.ok(key(1), 'the chip can be opened');
  assert.notEqual(key(1), key(2), 'and each opens its own lesson');
});

/** A new plan behind days that are filled in: a shift with note and field, a free day, a shift with own times. */
const filledRows = () => [
  { user_id: 1, date_key: '2026-10-14', shift_type_id: 1, note: 'swap with Kim', field_values: {} },
  { user_id: 1, date_key: '2026-10-15', shift_type_id: null, note: 'sick', field_values: {} },
  { user_id: 1, date_key: '2026-10-16', shift_type_id: 1, note: null, field_values: {}, start_time: '07:00', end_time: '11:00' },
];
/** `/schedule/entries` where the days of `filledRows()` keep this plan away. */
const covered = (/** @type {any} */ target = plan()) => ({ data: { entries: [], hidden_days: [{ user_id: 1, plan_id: target.id, date_key: '2026-10-14' }] } });
async function hidden(/** @type {(page: any) => unknown} */ fn) {
  const { offerToClear } = await import('../public/pages/schedule/plan-hidden.ts');
  const answers = { '/schedule/entries': covered(), '/schedule/overrides': { data: filledRows() }, '/schedule/plans': { data: [] }, '/schedule/subjects': { data: [] } };
  await withSchedule({ width: 390, path: '/schedule/plans', types: [shiftTypeRow()], answers }, async (page) => {
    await offerToClear(/** @type {any} */ (plan({ pause_public_holidays: false })));
    await settle(20);
    await fn(page);
  });
}
test('the sheet about filled days never opens over a form: the plan\'s card offers it', async () => {
  const { offerToClear, forgetHidden } = await import('../public/pages/schedule/plan-hidden.ts');
  const target = plan({ pause_public_holidays: false });
  const answers = { '/schedule/entries': covered(target), '/schedule/overrides': { data: filledRows() }, '/schedule/plans': { data: [target] }, '/schedule/subjects': { data: [] } };
  forgetHidden();
  await withSchedule({ width: 390, path: '/schedule/plans', types: [shiftTypeRow()], answers }, async (page) => {
    await settle(20);
    // Opened while the reads were on the way.
    const form = page.doc.createElement('div');
    form.className = 'modal-overlay';
    page.doc.body.appendChild(form);
    const before = page.opened.length;
    await offerToClear(/** @type {any} */ (target));
    await settle(20);
    assert.equal(page.opened.length, before, 'nothing is put over it');
    assert.ok(page.container.querySelector('.sp-card__covered'), 'the hint stands in the card');
    form.remove();
    await page.tap('[data-action="plan-hidden"]');
    await settle(30);
    assert.equal(page.opened.length, before + 1, 'and opens when asked for');
  });
});

test('the card says it quietly, read from the data: not for a plan that pauses anyway', async () => {
  const { forgetHidden } = await import('../public/pages/schedule/plan-hidden.ts');
  const target = plan({ pause_public_holidays: false });
  const day = { user_id: 1, plan_id: target.id, date_key: '2026-10-14' };
  // A filled day alone says nothing: the server has to name a day on which the plan would have had an entry.
  for (const [data, shown] of /** @type {[any, boolean][]} */ ([
    [{ entries: [], hidden_days: [day] }, true],
    [{ entries: [], hidden_days: [] }, false],
    [{ entries: [{ plan_id: target.id, date_key: '2026-10-19' }], hidden_days: [day] }, false],
  ])) {
    // What a new visit of the Schedule does.
    forgetHidden();
    const answers = { '/schedule/entries': { data }, '/schedule/overrides': { data: filledRows() }, '/schedule/plans': { data: [target] }, '/schedule/subjects': { data: [] } };
    await withSchedule({ width: 390, path: '/schedule/plans', now: '2026-10-14T12:00:00', types: [shiftTypeRow()], answers }, async (page) => {
      await settle(40);
      const line = page.container.querySelector('.sp-card__covered');
      assert.equal(Boolean(line), shown, JSON.stringify(data));
      if (line) assert.match(line.textContent, /schedule\.plans\.covered.*schedule\.plans\.coveredChange/);
      assert.ok(!page.container.querySelector('.sp-offer'), 'no box');
      assert.equal(page.opened.length, 0, 'nothing opens by itself');
      assert.ok(page.asked.some((path) => path.includes('hidden_days=1')));
    });
  }
  forgetHidden();
});

test('the sheet is titled after saving only when saving opened it', async () => {
  const { offerToClear, forgetHidden } = await import('../public/pages/schedule/plan-hidden.ts');
  const target = plan({ pause_public_holidays: false });
  const answers = { '/schedule/entries': covered(target), '/schedule/overrides': { data: filledRows() }, '/schedule/plans': { data: [target] }, '/schedule/subjects': { data: [] } };
  forgetHidden();
  await withSchedule({ width: 390, path: '/schedule/plans', now: '2026-10-14T12:00:00', types: [shiftTypeRow()], answers }, async (page) => {
    await settle(40);
    await offerToClear(/** @type {any} */ (target));
    await settle(20);
    assert.equal(page.opened.at(-1).title, 'schedule.plans.hiddenTitle');
    await page.dialog();
    await page.tap('[data-panel="keep"]');
    await settle(30);
    await page.tap('[data-action="plan-hidden"]');
    await settle(30);
    assert.equal(page.opened.at(-1).title, 'schedule.plans.coveredTitle');
  });
  forgetHidden();
});

test('after "leave them as they are" the quiet line stands in the card', async () => {
  const { offerToClear, forgetHidden } = await import('../public/pages/schedule/plan-hidden.ts');
  const target = plan({ pause_public_holidays: false });
  const answers = { '/schedule/entries': covered(target), '/schedule/overrides': { data: filledRows() }, '/schedule/plans': { data: [target] }, '/schedule/subjects': { data: [] } };
  forgetHidden();
  await withSchedule({ width: 390, path: '/schedule/plans', now: '2026-10-14T12:00:00', types: [shiftTypeRow()], answers }, async (page) => {
    await settle(40);
    await offerToClear(/** @type {any} */ (target));
    await settle(20);
    await page.dialog();
    await page.tap('[data-panel="keep"]');
    await settle(30);
    assert.ok(page.container.querySelector('.sp-card__covered [data-action="plan-hidden"]'));
  });
  forgetHidden();
});

test('a day undo that does not arrive stays offered; the later try leaves days written since', async () => {
  const rows = new Map();
  let offline_ = false;
  let limited = false;
  const slow = deferred();
  let hang = false;
  const write = (/** @type {string} */ _method, /** @type {string} */ path, /** @type {any} */ body) => {
    if (offline_) throw limited ? Object.assign(new Error('too many'), { status: 429 }) : offline();
    for (const date of body.clear) rows.delete(date);
    for (const day of body.days) rows.set(day.date_key, { user_id: 1, ...day });
    return { data: {} };
  };
  const answers = { '/schedule/entries': () => (hang ? slow.promise : { data: { entries: [] } }), '/schedule/overrides': () => ({ data: structuredClone([...rows.values()]) }), '/schedule/plans': { data: [] }, '/schedule/subjects': { data: [] } };
  await withSchedule({ width: 390, path: '/schedule/day', types: [shiftTypeRow()], answers, write }, async (page) => {
    const surface = page.doc.createElement('div');
    surface.id = 'toast-container-assertive';
    page.doc.body.appendChild(surface);
    const { offerDaysUndo } = await import('../public/pages/schedule/day-sheet.ts');
    for (const date of ['2026-10-14', '2026-10-15']) rows.set(date, { user_id: 1, date_key: date, shift_type_id: null, note: 'vacation' });
    const before = [{ date_key: '2026-10-14', shift_type_id: 1, note: 'was' }, { date_key: '2026-10-15', shift_type_id: 1, note: 'was' }];
    offerDaysUndo('saved', [{ userId: 1, previous: before }], async () => {});
    await settle(30);
    offline_ = true;
    const toasts = page.toasts.length;
    await undoLast(page);
    assert.match(offered(page).textContent, /undoFailedText/);
    assert.equal(page.toasts.length, toasts, 'not reported a second time beside the message');
    await press(page, '[data-retry]');
    assert.ok(offered(page), 'still there after a try that failed');
    limited = true;
    await press(page, '[data-retry]');
    assert.ok(offered(page), 'too many requests is not the end of it');
    offline_ = false;
    // The page takes long to load again: the message goes once the days are written.
    hang = true;
    rows.get('2026-10-15').note = 'written since';
    await press(page, '[data-retry]');
    assert.deepEqual([rows.get('2026-10-14').note, rows.get('2026-10-15').note], ['was', 'written since']);
    assert.ok(!offered(page));
    slow.resolve({ data: { entries: [] } });
    await settle(20);
  });
});

test('the sheet about filled days does not follow to another page', async () => {
  const { offerToClear, forgetHidden } = await import('../public/pages/schedule/plan-hidden.ts');
  const answers = { '/schedule/entries': covered(), '/schedule/overrides': { data: filledRows() } };
  forgetHidden();
  await withSchedule({ width: 390, path: '/schedule/day', types: [shiftTypeRow()], answers: { ...answers, '/schedule/plans': { data: [] }, '/schedule/subjects': { data: [] } } }, async (page) => {
    await settle(20);
    const before = page.opened.length;
    await offerToClear(/** @type {any} */ (plan({ pause_public_holidays: false })));
    await settle(20);
    assert.equal(page.opened.length, before);
  });
  forgetHidden();
});

const undoLast = async (/** @type {any} */ page) => {
  const [, , , undo] = page.toasts.at(-1);
  await undo();
  await settle(30);
};
const BULK = 'PUT /schedule/overrides/bulk';

test('clearing the days of a hidden plan, and its undo, are one request each and bring everything back', async () => {
  await hidden(async (page) => {
    const sheet = await page.dialog();
    assert.match(sheet.textContent, /clearShifts.*clearFree/s, 'it says what would go');
    await page.tap('[data-panel="clear"]');
    await settle(30);
    assert.deepEqual(writes(page), [BULK]);
    assert.deepEqual(page.bodies[0][2], { user_id: 1, days: [], clear: ['2026-10-14', '2026-10-15', '2026-10-16'] });
    await undoLast(page);
    assert.deepEqual(writes(page), [BULK, BULK], 'one request, nothing day by day');
    assert.deepEqual(page.bodies[1][2].days, [
      { date_key: '2026-10-14', shift_type_id: 1, note: 'swap with Kim', field_values: {} },
      { date_key: '2026-10-15', shift_type_id: null, note: 'sick', field_values: {} },
      { date_key: '2026-10-16', shift_type_id: 1, note: null, field_values: {}, start_time: '07:00', end_time: '11:00', keep_lessons: false },
    ]);
  });
});

test('a hidden plan can show beside the shifts, or everything stays as it is', async () => {
  await hidden(async (page) => {
    await page.dialog();
    await page.tap('[data-panel="beside"]');
    await settle(30);
    assert.deepEqual(page.bodies[0][2], { user_id: 1, clear: [], days: [
      { date_key: '2026-10-14', shift_type_id: 1, keep_lessons: true }, { date_key: '2026-10-15', shift_type_id: null, keep_lessons: true },
      { date_key: '2026-10-16', shift_type_id: 1, keep_lessons: true },
    ] }, 'the plan shows on free days too');
    await undoLast(page);
    assert.deepEqual(page.bodies[1][2].days.map((/** @type {any} */ day) => day.keep_lessons), [false, false, false]);
  });
  await hidden(async (page) => {
    await page.dialog();
    await page.tap('[data-panel="keep"]');
    await settle(20);
    assert.deepEqual(writes(page), []);
  });
});

test('a double tap on a subject fills one lesson; a second choice right after it fills the next', async () => {
  const subjects = { data: [{ id: 1, user_id: 1, name: 'Maths', short_name: null, room: null, teacher: null, color: null }] };
  const periods = [1, 2, 3].map((number) => ({ number, start_time: `0${7 + number}:00`, end_time: `0${7 + number}:45` }));
  await editing({ stored: grid({ weeks: 1, periods, items: [] }), answers: { '/schedule/subjects': subjects } }, async (page) => {
    const filled = () => [1, 2, 3].map((period) => /Maths/.test(page.container.querySelector(`[data-action="plan-cell"][data-day="1"][data-period="${period}"]`).textContent));
    await page.tap('[data-action="plan-cell"][data-day="1"][data-period="1"]');
    await page.dialog();
    await page.tap('[data-panel="subject"][data-id="1"]');
    await page.tap('[data-panel="subject"][data-id="1"]');
    assert.deepEqual(filled(), [true, false, false]);
    await new Promise((resolve) => setTimeout(resolve, 400));
    await page.tap('[data-panel="subject"][data-id="1"]');
    assert.deepEqual(filled(), [true, true, false], 'a double period is two deliberate taps');
  });
});

test('a lost answer to "Done" does not make the plan twice, also after the page was closed', async () => {
  const drafts = await import('../public/pages/schedule/plan-drafts.ts');
  const template = model.templatePlan('club', { userId: 1, name: 'Choir', today: '2026-10-14' });
  /** @type {string[]} */
  const keys = [];
  let lost = true;
  const made = plan({ id: 20, revision: 1, name: 'Choir' });
  let stored = false;
  const write = (/** @type {string} */ method) => {
    if (method === 'POST') stored = true;
    if (method === 'POST' && lost) { lost = false; throw new TypeError('Failed to fetch'); }
    return { data: made };
  };
  await withSchedule({ path: '/schedule/plans', width: 390, write, answers: { '/schedule/plans': () => ({ data: stored ? [made] : [] }), '/schedule/subjects': { data: [] }, '/schedule/entries': { data: { entries: [] } }, '/schedule/overrides': { data: [] } } }, async (page) => {
    await settle(30);
    const editor = await editorPage();
    editor.openEditor(/** @type {any} */ (template), { isNew: true });
    await (await shell()).update({ path: '/schedule/plan' });
    await settle(30);
    await editor.view.testApi.save('2026-10-14');
    await settle(30);
    // The page dies here: the draft carries the key.
    const [draft] = drafts.draftsOf(1);
    keys.push(/** @type {any} */ (draft.attempt).key);
    editor.resumeDraft(draft);
    await (await shell()).update({ path: '/schedule/plan' });
    await settle(30);
    await rename(page, 'Choir practice');
    await editor.view.testApi.save('2026-10-14');
    await settle(40);
    const posts = page.bodies.filter((/** @type {any[]} */ [method]) => method === 'POST');
    assert.equal(posts.length, 2);
    assert.deepEqual(posts[1][2], posts[0][2], 'the same request, so the server answers the first one again');
    assert.deepEqual(posts.map((/** @type {any} */ post) => post[3]?.headers?.['Idempotency-Key']), [keys[0], keys[0]]);
    assert.deepEqual(writes(page).slice(2), ['PUT /schedule/plans/20'], 'what changed since goes on top');
    assert.equal((/** @type {any} */ (page.bodies.at(-1)))[2].name, 'Choir practice');
  });
});

test('switching a converted plan on while its rotation is on asks first', async () => {
  const patterns = [{ id: 7, user_id: 1, name: 'Timetable', cycle_length: 7, anchor_date: '2026-10-05', is_active: 1, days: [] }];
  const answers = { '/schedule/plans': { data: [plan({ active: false, source_pattern_id: 7 })] }, '/schedule/subjects': { data: [] }, '/schedule/patterns': { data: patterns }, '/schedule/patterns/7/days': { data: [] } };
  for (const confirm of [false, true]) {
    await withSchedule({ path: '/schedule/plans', width: 390, confirm, answers, write: () => ({ data: plan() }) }, async (page) => {
      await settle(30);
      const input = /** @type {any} */ (page.container.querySelector('[data-plan-active]'));
      input.checked = true;
      input.dispatchEvent(new globalThis.Event('change', { bubbles: true }));
      await settle(40);
      assert.match(String(page.confirms.at(-1)), /twiceRotationTitle/);
      assert.deepEqual(writes(page), confirm ? ['PUT /schedule/plans/5', 'PUT /schedule/patterns/7'] : [], 'the plan first: never both off');
    });
  }
});

test('deleting a changed plan and undoing it brings both parts back', async () => {
  const first = plan({ valid_until: '2026-10-18' });
  const later = plan({ id: 6, revision: 1, valid_from: '2026-10-19' });
  let next = 30;
  const write = (/** @type {string} */ method, /** @type {string} */ _path, /** @type {any} */ body) => {
    if (method === 'DELETE') return { data: {} };
    if (method === 'POST') return { data: { ...first, ...body, id: next++, revision: 1 } };
    return { data: plan({ id: next++, revision: 1, valid_from: body.effective_from }), ended_plan: plan({ id: 30, revision: 2 }) };
  };
  await editing({ stored: first, write, answers: { '/schedule/plans': { data: [first, later] } } }, async (page) => {
    await page.tap('[data-action="plan-delete"]');
    await settle(40);
    const before = page.bodies.length;
    assert.deepEqual(writes(page), ['DELETE /schedule/plans/5?revision=3', 'DELETE /schedule/plans/6?revision=1']);
    const [, , , undo] = /** @type {any[]} */ (page.toasts.at(-1));
    await undo();
    await settle(40);
    assert.deepEqual(writes(page).slice(before), ['POST /schedule/plans', 'PUT /schedule/plans/30']);
    assert.equal(page.bodies.at(-1)[2].effective_from, '2026-10-19', 'the second part starts where it did');
  });
});

test('a draft belongs to its account: another one is neither offered nor resumed', async () => {
  const drafts = await import('../public/pages/schedule/plan-drafts.ts');
  await withSchedule({ path: '/schedule/plans', width: 390, answers: { '/schedule/plans': { data: [plan()] }, '/schedule/subjects': { data: [] } } }, async (page) => {
    drafts.storeDraft(/** @type {any} */ ({ key: drafts.draftKey(2, /** @type {any} */ (plan())), before: plan(), plan: plan({ name: 'Secret' }), isNew: false, week: 0, saturday: false, sunday: false }));
    assert.equal(drafts.draftsOf(2).length, 1);
    assert.deepEqual(drafts.draftsOf(1), []);
    assert.equal(drafts.draftFor(1, /** @type {any} */ (plan())), null);
    await (await shell()).update({ path: '/schedule/plans' });
    await settle(30);
    assert.ok(!page.container.querySelector('[data-action="plan-draft"]'));
    assert.ok(!page.container.textContent.includes('Secret'));
  });
});

const offline = () => Object.assign(new Error('offline'), { status: 0 });

test('a plan deleted after its answer was lost is made again under a new key', async () => {
  const drafts = await import('../public/pages/schedule/plan-drafts.ts');
  for (const changed of [false, true]) {
    let posts = 0;
    const made = plan({ id: 20, revision: 1, name: 'Choir' });
    const write = (/** @type {string} */ method) => {
      if (method !== 'POST') throw Object.assign(new Error('gone'), { status: 404, data: { reason: 'schedule_plan_not_found' } });
      if (++posts === 1) throw offline();
      // The second is the server replaying the first answer, the third a new request.
      return { data: posts === 2 ? made : { ...made, id: 21 } };
    };
    const answers = { '/schedule/plans': { data: [] }, '/schedule/subjects': { data: [] }, '/schedule/entries': { data: { entries: [] } }, '/schedule/overrides': { data: [] } };
    await withSchedule({ path: '/schedule/plans', width: 390, write, answers }, async (page) => {
      await settle(30);
      const editor = await editorPage();
      editor.openEditor(/** @type {any} */ (model.templatePlan('club', { userId: 1, name: 'Choir', today: '2026-10-14' })), { isNew: true });
      await (await shell()).update({ path: '/schedule/plan' });
      await settle(30);
      await editor.view.testApi.save('2026-10-14');
      await settle(30);
      if (changed) await rename(page, 'Choir practice');
      await editor.view.testApi.save('2026-10-14');
      await settle(40);
      const sent = page.bodies.filter((/** @type {any[]} */ [method]) => method === 'POST');
      assert.equal(sent.length, 3, 'the plan is not there: it is created once more');
      const keys = sent.map((/** @type {any} */ post) => post[3].headers['Idempotency-Key']);
      assert.ok(keys[0] === keys[1] && keys[1] !== keys[2], 'under a key of its own');
      assert.equal(sent[2][2].name, changed ? 'Choir practice' : 'Choir', 'with what the draft holds now');
      assert.deepEqual(drafts.draftsOf(1), []);
    });
  }
});

test('a plan deleted elsewhere while editing saves as new, under a new key', async () => {
  let gone = false;
  const write = (/** @type {string} */ method) => {
    if (method === 'PUT') { gone = true; throw Object.assign(new Error('gone'), { status: 404, data: { reason: 'schedule_plan_not_found' } }); }
    return { data: plan({ id: 22, revision: 1 }) };
  };
  await editing({ write, answers: { '/schedule/entries': { data: { entries: [] } }, '/schedule/overrides': { data: [] } } }, async (page) => {
    await rename(page, 'Studio');
    await (await editorPage()).view.testApi.save('2026-10-14');
    await settle(30);
    assert.ok(gone);
    await (await editorPage()).view.testApi.save('2026-10-14');
    await settle(30);
    assert.equal(page.bodies.at(-1)?.[0], 'POST');
    assert.ok(/** @type {any} */ (page.bodies.at(-1))[3].headers['Idempotency-Key']);
  });
});

/** The hidden-plan sheet over a small server that can lose answers. */
async function lossy(/** @type {(page: any, server: any) => unknown} */ fn, { confirm = true } = {}) {
  const { offerToClear } = await import('../public/pages/schedule/plan-hidden.ts');
  const server = { rows: new Map(filledRows().map((row) => [row.date_key, row])), lose: 0, refuse: 0 };
  const write = (/** @type {string} */ _method, /** @type {string} */ _path, /** @type {any} */ body) => {
    if (server.refuse) { server.refuse--; throw offline(); }
    for (const date of body.clear) server.rows.delete(date);
    for (const day of body.days) server.rows.set(day.date_key, { ...server.rows.get(day.date_key), user_id: 1, ...day });
    if (server.lose) { server.lose--; throw offline(); }
    return { data: {} };
  };
  const answers = { '/schedule/entries': covered(), '/schedule/overrides': () => ({ data: structuredClone([...server.rows.values()].sort((a, b) => a.date_key.localeCompare(b.date_key))) }), '/schedule/plans': { data: [] }, '/schedule/subjects': { data: [] } };
  await withSchedule({ width: 390, path: '/schedule/plans', types: [shiftTypeRow()], answers, write, confirm }, async (page) => {
    await offerToClear(/** @type {any} */ (plan({ pause_public_holidays: false })));
    await settle(20);
    await page.dialog();
    // The shell's own toast surface: the offer that stays lives there.
    const surface = page.doc.createElement('div');
    surface.id = 'toast-container-assertive';
    page.doc.body.appendChild(surface);
    await fn(page, server);
  });
}
const offered = (/** @type {any} */ page) => page.doc.querySelector('#toast-container-assertive .sp-retry');
const press = async (/** @type {any} */ page, /** @type {string} */ which) => {
  offered(page).querySelector(which).dispatchEvent(new globalThis.Event('click', { bubbles: true }));
  await settle(30);
};
const clearNow = async (/** @type {any} */ page) => { await page.tap('[data-panel="clear"]'); await settle(30); };

test('a lost answer to clearing still offers the undo; a write that did not arrive says so', async () => {
  await lossy(async (page, server) => {
    server.lose = 1;
    await clearNow(page);
    assert.equal(server.rows.size, 0);
    assert.match(String(page.toasts.at(-1)[0]), /schedule\.plans\.cleared/);
    await undoLast(page);
    assert.equal(server.rows.size, 3);
  });
  await lossy(async (page, server) => {
    server.refuse = 1;
    await clearNow(page);
    assert.match(page.doc.querySelector('.sp-warning').textContent, /writeFailed/);
    assert.equal(server.rows.size, 3);
  });
});

test('an undo that does not arrive stays offered, opens nothing, and a later try leaves newer days alone', async () => {
  await lossy(async (page, server) => {
    await clearNow(page);
    server.refuse = 1;
    const dialogs = page.opened.length;
    await undoLast(page);
    assert.equal(server.rows.size, 0);
    assert.equal(page.opened.length, dialogs, 'nothing is put over what is open');
    assert.match(offered(page).textContent, /undoFailedText/);
    assert.ok('toastPersistent' in offered(page).dataset, 'it stays until closed');
    await (await shell()).update({ path: '/schedule/day' });
    server.refuse = 1;
    await press(page, '[data-retry]');
    assert.ok(offered(page), 'still there after a try that failed');
    server.rows.set('2026-10-15', { user_id: 1, date_key: '2026-10-15', shift_type_id: 1, note: 'written since' });
    await press(page, '[data-retry]');
    assert.equal(server.rows.size, 3);
    assert.equal(server.rows.get('2026-10-15').note, 'written since');
    assert.equal(server.rows.get('2026-10-14').note, 'swap with Kim');
    assert.ok(!offered(page));
  });
});

test('the offer says whose days it holds, and a session that ends does not drop it silently', async () => {
  await lossy(async (page, server) => {
    await clearNow(page);
    server.refuse = 1;
    await undoLast(page);
    assert.match(offered(page).textContent, /Admin · .*2026-10-14.*2026-10-16/);
    globalThis.window.dispatchEvent(new globalThis.Event('yuvomi:session-end'));
    assert.ok(!offered(page), 'the shell goes, the message with it');
    const note = /** @type {any} */ (page.doc.body.querySelector('.sp-lost'));
    assert.match(note.textContent, /schedule\.plans\.undoLost/, 'said outside the shell');
    const top = sheet('layout.css').value(elementOf('<div class="toast sp-lost"></div>', '.sp-lost'), 'top', { env: PHONE });
    assert.ok(top && top !== 'auto', 'not over the bar at the bottom');
    assert.doesNotMatch(note.textContent, /Admin|2026/, 'no name or day on the sign-in page');
    globalThis.window.dispatchEvent(new globalThis.Event('yuvomi:session-start'));
    assert.ok(!page.doc.body.querySelector('.sp-lost'), 'gone when somebody signs in');
  });
});

test('closing the offer asks first', async () => {
  // The confirm of clearing is answered before the answers are changed: only the one of closing says no.
  for (const close of [true, false]) {
    await lossy(async (page, server) => {
      await clearNow(page);
      server.refuse = 1;
      await undoLast(page);
      if (!close) /** @type {any} */ (globalThis).__confirmOverModal = async (/** @type {string} */ question, /** @type {any} */ opts) => { page.asks.push({ kind: 'over', question, opts }); return false; };
      await press(page, '[data-drop]');
      assert.match(page.asks.at(-1).opts.detail, /^Admin · .*2026-10-14.*2026-10-16\. schedule\.plans\.undoDropDetail$/, 'the question says whose days');
      assert.equal(Boolean(offered(page)), !close);
    });
  }
});

test('back to the rotation with the answer lost: its plan is still switched off', async () => {
  const patterns = [{ id: 7, user_id: 1, name: 'Timetable', cycle_length: 7, anchor_date: '2026-10-05', is_active: 0, days: [] }];
  const write = (/** @type {string} */ _method, /** @type {string} */ path, /** @type {any} */ body) => {
    if (!path.includes('/patterns/')) return { data: {} };
    patterns[0].is_active = body.is_active ? 1 : 0;
    throw offline();
  };
  const answers = { '/schedule/plans': { data: [plan({ source_pattern_id: 7 })] }, '/schedule/subjects': { data: [] }, '/schedule/patterns': () => ({ data: structuredClone(patterns) }), '/schedule/patterns/7/days': { data: [] } };
  await withSchedule({ path: '/schedule/plans', width: 390, answers, write }, async (page) => {
    await settle(30);
    const input = /** @type {any} */ (page.container.querySelector('[data-rotation-active="7"]'));
    input.checked = true;
    input.dispatchEvent(new globalThis.Event('change', { bubbles: true }));
    await settle(60);
    assert.deepEqual(writes(page), ['PUT /schedule/patterns/7', 'PUT /schedule/plans/5']);
  });
});

test('a day changed while the question stands is asked about again, and undo brings the newer one', async () => {
  await lossy(async (page, server) => {
    let asked = 0;
    const push = page.confirms.push.bind(page.confirms);
    page.confirms.push = (/** @type {any} */ question) => {
      if (!asked++) server.rows.set('2026-10-14', { ...server.rows.get('2026-10-14'), note: 'changed meanwhile' });
      return push(question);
    };
    await clearNow(page);
    assert.equal(asked, 2);
    assert.equal(page.asks.at(-1).opts.detail, 'schedule.plans.clearChanged');
    await undoLast(page);
    assert.equal(server.rows.get('2026-10-14').note, 'changed meanwhile');
  });
});

test('more days than one request takes are never reported as done in part', async () => {
  await lossy(async (page, server) => {
    for (let i = 0; i < 367; i++) {
      const date = addLocalDays('2026-10-17', i);
      server.rows.set(date, { user_id: 1, date_key: date, shift_type_id: 1 });
    }
    const to = page.doc.querySelector('.sv-panel [name="clear-to"]') ?? page.doc.querySelector('[name="clear-to"]');
    to.value = '2027-12-31';
    await page.tap('[data-panel="beside"]');
    await settle(30);
    assert.deepEqual(writes(page), []);
    assert.match(page.doc.querySelector('.sp-warning').textContent, /clearTooMany/);
  });
});

test('if the rotation cannot be switched off, the plan goes off again', async () => {
  const patterns = [{ id: 7, user_id: 1, name: 'Timetable', cycle_length: 7, anchor_date: '2026-10-05', is_active: 1, days: [] }];
  let on = false;
  const write = (/** @type {string} */ _method, /** @type {string} */ path, /** @type {any} */ body) => {
    if (path.includes('/patterns/')) throw offline();
    on = body.active;
    return { data: {} };
  };
  const answers = { '/schedule/plans': () => ({ data: [plan({ active: on, source_pattern_id: 7 })] }), '/schedule/subjects': { data: [] }, '/schedule/patterns': { data: patterns }, '/schedule/patterns/7/days': { data: [] } };
  await withSchedule({ path: '/schedule/plans', width: 390, answers, write }, async (page) => {
    await settle(30);
    const input = /** @type {any} */ (page.container.querySelector('[data-plan-active]'));
    input.checked = true;
    input.dispatchEvent(new globalThis.Event('change', { bubbles: true }));
    await settle(60);
    assert.deepEqual(writes(page), ['PUT /schedule/plans/5', 'PUT /schedule/patterns/7', 'PUT /schedule/plans/5']);
    assert.equal(on, false, 'all as it was');
  });
});

test('if the plan cannot be switched off, the rotation goes off again', async () => {
  const patterns = [{ id: 7, user_id: 1, name: 'Timetable', cycle_length: 7, anchor_date: '2026-10-05', is_active: 0, days: [] }];
  const write = (/** @type {string} */ _method, /** @type {string} */ path, /** @type {any} */ body) => {
    if (path.includes('/plans/')) throw offline();
    patterns[0].is_active = body.is_active ? 1 : 0;
    return { data: {} };
  };
  const answers = { '/schedule/plans': { data: [plan({ source_pattern_id: 7 })] }, '/schedule/subjects': { data: [] }, '/schedule/patterns': () => ({ data: structuredClone(patterns) }), '/schedule/patterns/7/days': { data: [] } };
  await withSchedule({ path: '/schedule/plans', width: 390, answers, write }, async (page) => {
    await settle(30);
    const input = /** @type {any} */ (page.container.querySelector('[data-rotation-active="7"]'));
    input.checked = true;
    input.dispatchEvent(new globalThis.Event('change', { bubbles: true }));
    await settle(60);
    assert.deepEqual(writes(page), ['PUT /schedule/patterns/7', 'PUT /schedule/plans/5', 'PUT /schedule/patterns/7']);
    assert.equal(patterns[0].is_active, 0, 'all as it was');
  });
});

test('a replayed plan that is deleted before the change lands is created once, not replayed again', async () => {
  let posts = 0;
  const made = plan({ id: 20, revision: 1, name: 'Choir' });
  const write = (/** @type {string} */ method) => {
    if (method !== 'POST') throw Object.assign(new Error('gone'), { status: 404, data: { reason: 'schedule_plan_not_found' } });
    if (++posts === 1) throw offline();
    return { data: made };
  };
  const answers = { '/schedule/plans': { data: [made] }, '/schedule/subjects': { data: [] }, '/schedule/entries': { data: { entries: [] } }, '/schedule/overrides': { data: [] } };
  await withSchedule({ path: '/schedule/plans', width: 390, write, answers }, async (page) => {
    await settle(30);
    const editor = await editorPage();
    editor.openEditor(/** @type {any} */ (model.templatePlan('club', { userId: 1, name: 'Choir', today: '2026-10-14' })), { isNew: true });
    await (await shell()).update({ path: '/schedule/plan' });
    await settle(30);
    await editor.view.testApi.save('2026-10-14');
    await rename(page, 'Choir practice');
    await editor.view.testApi.save('2026-10-14');
    await settle(30);
    await editor.view.testApi.save('2026-10-14');
    await settle(40);
    const keys = page.bodies.filter((/** @type {any[]} */ [method]) => method === 'POST').map((/** @type {any} */ post) => post[3].headers['Idempotency-Key']);
    assert.equal(keys.length, 3);
    assert.notEqual(keys[2], keys[1], 'the key of the deleted plan is gone');
  });
});

// ------------------------------------------------------------------ the plans page and what moved to it

const rotation = (/** @type {Record<string, unknown>} */ over) => ({ id: 7, user_id: 1, name: 'Office', cycle_length: 7, anchor_date: '2026-10-05', valid_from: null, valid_until: null, is_active: 0, days: [], ...over });
const listed = (/** @type {any[]} */ plans, /** @type {any[]} */ patterns, /** @type {Record<string, unknown>} */ extra = {}) => ({
  '/schedule/plans': { data: plans }, '/schedule/subjects': { data: [] }, '/schedule/patterns': { data: patterns },
  ...Object.fromEntries(patterns.map((row) => [`/schedule/patterns/${row.id}/days`, { data: row.days }])), ...extra,
});

test('switched-off ones wait in a closed group, two of one name are told apart, and one "+" makes a new plan', async () => {
  const patterns = [rotation({}), rotation({ id: 8, name: 'Nights', valid_until: '2026-12-31' })];
  await withSchedule({ path: '/schedule/plans', width: 390, answers: listed([plan({ source_pattern_id: 7 })], patterns) }, async (page) => {
    await settle(30);
    const names = (/** @type {any} */ root) => [...root.querySelectorAll('.sp-card__name')].map((/** @type {any} */ el) => el.textContent);
    const fold = /** @type {any} */ (page.container.querySelector('.sp-page .sv-fold'));
    assert.ok(fold && !fold.hasAttribute('open'), 'closed');
    assert.deepEqual(names(fold), ['Nights', 'schedule.plans.oldVersion{"name":"Office"}']);
    assert.match(fold.querySelector('summary')?.textContent ?? '', /schedule\.plans\.off.*Nights, schedule\.plans\.oldVersion/);
    assert.match(fold.textContent, /schedule\.plans\.untilDate/, 'a rotation says how long it holds, as it did under shift types');
    assert.equal(names(page.container.querySelector('.sp-page')).length, 3);
    assert.ok(!page.container.querySelector('.sp-page [data-action="plan-new"]'), 'the "+" is the one way');
    await page.tap('.sv-fold__head');
    (await import('../public/pages/schedule/shared.ts')).renderSchedulePage();
    await settle(20);
    assert.ok(page.container.querySelector('.sp-page .sv-fold') !== fold, 'drawn anew');
    assert.ok(/** @type {any} */ (page.container.querySelector('.sp-page .sv-fold')).hasAttribute('open'), 'and as it was left');
  });
  await withSchedule({ path: '/schedule/plans', width: 390, answers: listed([], []) }, async (page) => {
    await settle(30);
    assert.ok(page.container.querySelector('.sp-page [data-action="plan-new"]'), 'without any plan the button stays');
  });
});

test('a rotation is deleted from its own dialog, after a question', async () => {
  for (const confirm of [false, true]) {
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/plans', width: 390, confirm, answers: listed([], [rotation({ is_active: 1 })]) }, async (page) => {
      await settle(30);
      await page.tap('[data-action="plan-rotation"]');
      const brush = /** @type {any} */ ((await page.dialog()).querySelector('.rotation-brush'));
      assert.ok(brush.querySelector('.schedule-shift__name') && !brush.querySelector('.schedule-shift__code'), 'a brush names its type once');
      await page.tap('[data-delete-rotation]');
      await settle(30);
      assert.equal(page.asks.at(-1)?.kind, 'over', 'asked over the dialog, which stays on "no"');
      assert.deepEqual(writes(page), confirm ? ['DELETE /schedule/patterns/7'] : []);
    });
  }
});

test('a club plan offers no school subjects; a work plan keeps the row', async () => {
  await editing({ stored: plan({ category: 'club' }) }, async (page) => {
    assert.ok(!page.container.querySelector('[data-action="plan-subject-list"]'));
    assert.ok(page.container.querySelector('[data-action="plan-validity"]'));
  });
  await editing({}, async (page) => {
    assert.ok(page.container.querySelector('[data-action="plan-subject-list"]'));
  });
});

test('taking a timetable over asks about school holidays when the household knows them, on for a school', async () => {
  const day = (/** @type {number} */ id, /** @type {number} */ type) => ({ id, position: 0, shift_type_id: type, field_values: {} });
  const patterns = [rotation({ name: 'Timetable', is_active: 1, days: [day(1, 1), day(2, 2)] })];
  const sent = /** @type {any[]} */ ([]);
  const write = (/** @type {string} */ _method, /** @type {string} */ path, /** @type {any} */ body) => {
    if (!path.endsWith('/convert')) return { data: {} };
    if (body.dry_run) return { data: { plan: { items: [] }, fields: [], mapping: {}, subjects: [], skipped: 0, revealed_pattern_ids: [] } };
    sent.push(body.pause_school_holidays);
    return { data: { plan: plan({ id: 11 }), created_subject_ids: [] } };
  };
  const prefs = { '/preferences': { data: { holiday_country: 'DE', holiday_show_school: true } } };
  for (const [extra, untick, want] of /** @type {Array<[Record<string, unknown>, boolean, boolean]>} */ ([[prefs, false, true], [prefs, true, false], [{}, false, false]])) {
    await withSchedule({ path: '/schedule/plans', width: 390, write, answers: listed([], patterns, extra) }, async (page) => {
      await settle(30);
      await page.tap('[data-action="plan-convert"]');
      await page.dialog();
      const toggle = /** @type {any} */ (page.doc.querySelector('.sv-panel [name="pause_school_holidays"]'));
      assert.equal(Boolean(toggle), extra === prefs, 'only with a source of holidays');
      if (toggle) assert.ok(toggle.checked, 'on for a school');
      if (untick) {
        toggle.checked = false;
        toggle.dispatchEvent(new globalThis.Event('change', { bubbles: true }));
        await settle(10);
      }
      await page.tap('[data-panel="convert"]');
      await settle(40);
      assert.equal(sent.at(-1), want);
    });
  }
});

test('someone who left the household and still owns a rhythm keeps a chip, so it can be switched off', async () => {
  const left = { id: 9, display_name: 'Gone', deactivated_at: '2026-01-01' };
  const patterns = [rotation({ user_id: 9, name: 'Their shifts', is_active: 1 })];
  const extra = { '/auth/users': { data: [{ id: 1, display_name: 'Ada' }, { id: 2, display_name: 'Ben' }, left] }, '/schedule/household-members': { data: [{ id: 1, display_name: 'Ada' }, { id: 2, display_name: 'Ben' }] } };
  for (const rows of [patterns, []]) {
    await withSchedule({ path: '/schedule/plans', width: 390, answers: listed([], rows, extra) }, async (page) => {
      await settle(30);
      assert.equal(Boolean(page.container.querySelector('.sp-page [data-action="plan-person"][data-id="9"]')), rows.length > 0, 'only while there is something of theirs');
      if (!rows.length) return;
      await page.tap('.sp-page [data-action="plan-person"][data-id="9"]');
      await settle(20);
      assert.ok(page.container.querySelector('.sp-page [data-rotation-active="7"]'), 'their rhythm, with its switch');
    });
  }
});

test('switching a rhythm off leaves the focus on the closed group it went into, not inside it', async () => {
  const patterns = [rotation({ name: 'Nights', is_active: 1 })];
  const write = () => { patterns[0].is_active = 0; return { data: {} }; };
  await withSchedule({ path: '/schedule/plans', width: 390, write, answers: listed([], patterns) }, async (page) => {
    await settle(30);
    const toggle = /** @type {any} */ (page.container.querySelector('[data-rotation-active="7"]'));
    toggle.checked = false;
    toggle.dispatchEvent(new globalThis.Event('change', { bubbles: true }));
    await settle(60);
    assert.equal(/** @type {any} */ (page.doc.activeElement)?.className, 'sv-fold__head');
  });
});

test('the editor names the same week of a plan as the server', async () => {
  process.env.DB_PATH = ':memory:';
  const { itemOccursOn } = await import('../server/services/schedule-plans.ts');
  // Across two year changes, with an anchor in the middle of a week and days before it.
  for (const weeks of [2, 3]) {
    const plan = { weeks, anchor_date: '2026-10-14' };
    for (let offset = -120; offset <= 480; offset += 1) {
      const day = addLocalDays(plan.anchor_date, offset);
      const week = model.weekIndexOf(plan, day);
      const weekday = new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
      assert.ok(itemOccursOn(plan, { date: null, weekday, week_index: week }, day), `${day}, ${weeks} weeks: week ${week}`);
    }
  }
});
