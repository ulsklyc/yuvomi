/**
 * Module: behaviour tests of the household sections in the module sheets (Phase 4, R1 modules)
 * Purpose: what modules-options, -countdowns, -rewards, -health, -kitchen and -calendar
 *          (public/settings/pages/) show and send. Written against the sheets before their redraw
 *          with lit-html, so that the redraw changes no expectation.
 *
 * The personal sections of the same sheets stand in test-settings-modules-browser.js, the lists of
 * modules (navigation, active, install) in test-settings-module-lists-browser.js.
 *
 * Run: npm run test:settings-module-sheets-browser (builds the browser-test layout first)
 * Dependencies: test/settings-sheet-harness.js, test/settings-module-hands.js, test/document-guards-harness.js
 */

import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './document-guards-harness.js';
import { openSheetPage, refusal } from './settings-sheet-harness.js';
import { handsOf } from './settings-module-hands.js';

// The page-side `import(path)` calls are browser URLs, but test:db-isolation
// cannot tell them from a Node import that might reach server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {Awaited<ReturnType<typeof openSheetPage>>} */
let sheet;
/** @type {ReturnType<typeof handsOf>} */
let hands;

/** `--test-timeout` ends a case, not a hook: a page that hangs must not hold the job. */
const HOOK = { timeout: 60_000 };

before(async () => {
  harness = await startHarness();
  sheet = await openSheetPage(harness);
  hands = handsOf(sheet);
}, { timeout: 120_000 });

afterEach(async () => {
  assert.deepEqual(await sheet.finish(), [], 'the page reported errors');
}, HOOK);

// The page goes with its browser: closing one that hangs would wait without an end.
after(async () => { await harness?.close(); }, HOOK);

// ------------------------------------------------------------------ options: one switch each

/** id, sheet, preference as read (off, on), body when switched on, name, toast, hint. */
const SWITCHES = /** @type {Array<{ id: string, path: string, off: object, on: object, sent?: object, label: string, toast: string, hint: string }>} */ ([
  { id: 'budget-mode-personal', path: '/settings/modules/budget', off: { budget_mode: 'shared' }, on: { budget_mode: 'personal' }, label: 'budgetModePersonalLabel', toast: 'budgetModeSaved', hint: 'budgetModeHint' },
  { id: 'health-cycle-enabled', path: '/settings/modules/health', off: { health_cycle_enabled: false }, on: { health_cycle_enabled: true }, label: 'healthCycleEnableLabel', toast: 'healthCycleSaved', hint: 'healthCycleHint' },
  { id: 'housekeeping-payment-tasks', path: '/settings/modules/housekeeping', off: { housekeeping_payment_tasks: false }, on: { housekeeping_payment_tasks: true }, label: 'housekeepingPaymentTasksLabel', toast: 'housekeepingPaymentTasksSaved', hint: 'housekeepingPaymentTasksHint' },
  { id: 'tasks-subtasks-expanded', path: '/settings/modules/tasks', off: { tasks_subtasks_expanded: false }, on: { tasks_subtasks_expanded: true }, label: 'tasksSubtasksExpandedLabel', toast: 'tasksSubtasksExpandedSaved', hint: 'tasksSubtasksExpandedHint' },
  { id: 'tasks-show-creator', path: '/settings/modules/tasks', off: { tasks_show_creator: false }, on: { tasks_show_creator: true }, label: 'tasksShowCreatorLabel', toast: 'tasksShowCreatorSaved', hint: 'tasksShowCreatorHint' },
  { id: 'contacts-family-name-first', path: '/settings/modules/contacts', off: { contact_name_order: 'given_first' }, on: { contact_name_order: 'family_first' }, label: 'contactsFamilyNameFirstLabel', toast: 'contactsFamilyNameFirstSaved', hint: 'contactsFamilyNameFirstHint' },
]);

for (const { id, path, off, on, label, toast, hint } of SWITCHES) {
  test(`the switch ${id} shows what is stored, saves at once and goes back on a failure`, async () => {
    const box = `#${id}`;
    await hands.open(path, off);
    assert.equal((await sheet.see(box))?.checked, false);
    assert.equal(await hands.named(box), await sheet.t(`settings.${label}`));
    assert.deepEqual(await sheet.described(box), [await sheet.t(`settings.${hint}`)]);

    hands.savesAs();
    await sheet.click(box);
    assert.deepEqual(await hands.saved(), on);
    await hands.told(`settings.${toast}`);
    await hands.usable(box);
    assert.equal((await sheet.see(box))?.checked, true);

    hands.refuses();
    await sheet.click(box);
    assert.deepEqual(await hands.saved(), off);
    await hands.failedToast();
    await hands.usable(box);
    assert.equal((await sheet.see(box))?.checked, true, 'the switch shows what holds');
  });
}

test('the cycle is on until the household switches it off, every other option off until it is switched on', async () => {
  for (const { id, path } of SWITCHES) {
    await hands.open(path);
    assert.equal((await sheet.see(`#${id}`))?.checked, id === 'health-cycle-enabled', id);
  }
});

test('each module sheet has its own options and none of another module', async () => {
  for (const path of new Set(SWITCHES.map((entry) => entry.path))) {
    await hands.open(path);
    for (const entry of SWITCHES) assert.equal(await sheet.see(`#${entry.id}`) !== null, entry.path === path, `${entry.id} on ${path}`);
  }
});

test('the budget sheet leads to the currency, inside the app', async () => {
  await hands.open('/settings/modules/budget');
  assert.equal((await sheet.see('#budget-region-link'))?.attrs.href, '/settings/personal/appearance');
  await sheet.click('#budget-region-link');
  assert.deepEqual((await sheet.navigated()).map(([path]) => path), ['/settings/personal/appearance']);
});

test('the shift templates are one list of what is hidden: each switch sends all three', async () => {
  const box = (/** @type {string} */ key) => `#schedule-template-${key}`;
  await hands.open('/settings/modules/schedule', { schedule_hidden_templates: ['school'] });
  const states = async () => Promise.all(['work', 'school', 'university'].map(async (key) => (await sheet.see(box(key)))?.checked));
  assert.deepEqual(await states(), [true, false, true], 'on means shown');
  assert.equal(await hands.named(box('work')), await sheet.t('schedule.templateWork'));

  hands.savesAs();
  await sheet.click(box('university'));
  assert.deepEqual(await hands.saved(), { schedule_hidden_templates: ['school', 'university'] });
  await hands.told('settings.scheduleTemplatesSaved');
  await hands.usable(box('university'));

  hands.refuses();
  await sheet.click(box('school'));
  assert.deepEqual(await hands.saved(), { schedule_hidden_templates: ['university'] });
  await hands.failedToast();
  for (const key of ['work', 'school', 'university']) await hands.usable(box(key));
  assert.deepEqual(await states(), [true, false, false], 'only the failed one goes back');
});

// ------------------------------------------------------------------ one number that saves on leaving

/** Types over a field as a person does. @param {string} field @param {string} text */
async function type(field, text) {
  await sheet.page.focus(field);
  await sheet.page.$eval(field, (el) => /** @type {HTMLInputElement} */ (el).select());
  await sheet.page.keyboard.press('Backspace');
  if (text) await sheet.page.keyboard.type(text);
}
const leave = () => sheet.page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).blur());

const NUMBERS = [
  { path: '/settings/modules/overview', field: '#countdown-grace-days', pref: 'countdown_grace_days', max: 90, label: 'countdownGraceDaysLabel', toast: 'countdownGraceDaysSaved', invalid: 'countdownGraceDaysInvalid' },
  { path: '/settings/modules/rewards', field: '#rewards-default-points', pref: 'tasks_default_points', max: 10000, label: 'rewardsDefaultPointsLabel', toast: 'rewardsDefaultPointsSaved', invalid: 'rewardsDefaultPointsInvalid' },
];
for (const { path, field, pref, max, label, toast, invalid } of NUMBERS) {
  test(`${pref} has no save button: leaving and Enter save, Escape takes back, a wrong value is named (H12, #1027)`, async () => {
    const error = `${field}-error`;
    sheet.answer('GET /tasks/points/affected', { data: { count: 0 } });
    await hands.open(path, { [pref]: 7 });
    const stored = await sheet.see(field);
    assert.deepEqual([stored?.value, stored?.attrs.min, stored?.attrs.max], ['7', '0', String(max)], 'the arrows of the field stop where the server does');
    assert.equal(await hands.named(field), await sheet.t(`settings.${label}`));
    assert.equal(await sheet.page.$eval(field, (el) => /** @type {HTMLInputElement} */ (el).form?.querySelectorAll('button').length), 0);
    const calm = await sheet.described(field);
    assert.ok(calm.length > 0, 'the hint belongs to the field');

    // Emptied is not zero, and neither is too much or less than nothing.
    for (const wrong of ['', '-1', String(max + 1)]) {
      await type(field, wrong);
      await leave();
      await sheet.says(error, await sheet.t(`settings.${invalid}`, { max }));
      assert.equal((await sheet.see(field))?.attrs['aria-invalid'], 'true', wrong);
      assert.deepEqual(await sheet.described(field), [...calm, await sheet.t(`settings.${invalid}`, { max })]);
    }
    assert.deepEqual(sheet.takeWrites(), [], 'nothing wrong is sent');

    hands.savesAs();
    await type(field, String(max));
    await leave();
    assert.deepEqual(await hands.saved(), { [pref]: max });
    await hands.told(`settings.${toast}`);
    await hands.usable(field);
    assert.equal((await sheet.see(field))?.attrs['aria-invalid'], undefined);
    assert.equal((await sheet.see(error))?.shown, false);

    await sheet.page.focus(field);
    await leave();
    await type(field, '3');
    await sheet.page.keyboard.press('Enter');
    assert.deepEqual(await hands.saved(), { [pref]: 3 }, 'the same value again was no write');
    await hands.told(`settings.${toast}`);
    await hands.usable(field);
    assert.equal(await sheet.page.evaluate(() => `#${document.activeElement?.id}`), field, 'Enter leaves the focus');

    await type(field, '9');
    await sheet.page.keyboard.press('Escape');
    assert.equal((await sheet.see(field))?.value, '3');

    hands.refuses();
    await type(field, '5');
    await leave();
    assert.deepEqual(await hands.saved(), { [pref]: 5 });
    await sheet.until('the failure stands at the field', (sel) => !document.querySelector(sel)?.hidden, error);
    assert.equal((await sheet.see(field))?.value, '3', 'the field shows what holds');
    assert.ok(!(await sheet.see(error))?.text.includes('SERVER TEXT'));
    assert.deepEqual(await sheet.takeToasts(), [], 'said once');

    // Enter and then leaving is one save, not two.
    hands.savesAs();
    await sheet.hold('/preferences');
    await type(field, '8');
    await sheet.page.keyboard.press('Enter');
    await sheet.until('the save is on its way', () => /** @type {any} */ (window).__settingsHeld() === 1);
    await leave();
    assert.equal(await sheet.heldCount(), 1);
    await sheet.release();
    assert.deepEqual(await hands.saved(), { [pref]: 8 });
    await hands.told(`settings.${toast}`);
    await hands.usable(field);
  });
}

test('an overview without a stored grace period stands at seven days, points at none', async () => {
  await hands.open('/settings/modules/overview');
  assert.equal((await sheet.see('#countdown-grace-days'))?.value, '7');
  await hands.open('/settings/modules/rewards');
  assert.equal((await sheet.see('#rewards-default-points'))?.value, '0');
});

// ------------------------------------------------------------------ rewards

for (const { id, pref, start, label, hint } of [
  { id: 'rewards-require-approval', pref: 'rewards_require_approval', start: true, label: 'rewardsApprovalLabel', hint: 'rewardsApprovalHint' },
  { id: 'tasks-late-decay', pref: 'tasks_late_decay_enabled', start: false, label: 'rewardsLateDecayLabel', hint: 'rewardsLateDecayHint' },
]) {
  test(`the rewards switch ${id} is ${start ? 'on' : 'off'} without a stored choice, saves at once and goes back on a failure`, async () => {
    const box = `#${id}`;
    await hands.open('/settings/modules/rewards');
    assert.equal((await sheet.see(box))?.checked, start);
    assert.equal(await hands.named(box), await sheet.t(`settings.${label}`));
    assert.deepEqual(await sheet.described(box), [await sheet.t(`settings.${hint}`)]);

    hands.refuses();
    await sheet.click(box);
    assert.deepEqual(await hands.saved(), { [pref]: !start });
    await hands.failedToast();
    await hands.usable(box);
    assert.equal((await sheet.see(box))?.checked, start, 'the switch shows what holds');

    hands.savesAs();
    await sheet.click(box);
    assert.deepEqual(await hands.saved(), { [pref]: !start });
    await hands.told('settings.rewardsSaved');
    await hands.open('/settings/modules/rewards', { [pref]: !start });
    assert.equal((await sheet.see(box))?.checked, !start, 'the stored choice stands');
  });
}

test('a new default asks whether open tasks on the old one follow, and names how many (#578)', async () => {
  const FIELD = '#rewards-default-points';
  hands.savesAs();
  sheet.answer('GET /tasks/points/affected', { data: { count: 4 } });
  sheet.answer('POST /tasks/points/rebase', { data: { updated: 4 } });
  await hands.open('/settings/modules/rewards', { tasks_default_points: 5 });
  await type(FIELD, '8');
  await leave();
  const question = await hands.answered(true);
  assert.ok(question.includes(await sheet.t('settings.rewardsDefaultPointsRebaseTitle', { count: 4, from: 5, to: 8 })), question);
  await sheet.until('the tasks followed', () => /** @type {any} */ (window).__toasts.length > 1);
  assert.deepEqual((await sheet.takeToasts()).at(-1), ['success', await sheet.t('settings.rewardsDefaultPointsRebased', { count: 4 })]);
  const requests = sheet.takeRequests();
  assert.ok(requests.some(({ path }) => path === '/tasks/points/affected?points=5'), JSON.stringify(requests));
  assert.deepEqual(requests.filter(({ method }) => method === 'POST').map(({ path, body }) => [path, body]), [['/tasks/points/rebase', { from: 5, to: 8 }]]);

  // "No" keeps the tasks; no task, or no default before, asks nothing.
  await hands.dialogGone();
  await type(FIELD, '9');
  await leave();
  await hands.answered(false);
  assert.ok(!sheet.takeWrites().some(({ path }) => path === '/tasks/points/rebase'));
  for (const [count, from] of [[0, 5], [4, 0]]) {
    sheet.answer('GET /tasks/points/affected', { data: { count } });
    await hands.open('/settings/modules/rewards', { tasks_default_points: from });
    await type(FIELD, '11');
    await leave();
    await hands.told('settings.rewardsDefaultPointsSaved');
    await hands.usable(FIELD);
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    assert.equal(await sheet.page.evaluate(() => document.querySelectorAll('dialog[open]').length), 0, `${count} tasks, default ${from} before`);
  }
});

test('the question about open tasks does not cover a dialog opened meanwhile (#2134)', async () => {
  const FIELD = '#rewards-default-points';
  hands.savesAs();
  sheet.answer('GET /tasks/points/affected', { data: { count: 4 } });
  await hands.open('/settings/modules/rewards', { tasks_default_points: 5 });
  await sheet.hold('/tasks/points/affected');
  await type(FIELD, '8');
  await leave();
  await sheet.until('the number of tasks is asked for', () => /** @type {any} */ (window).__settingsHeld() === 1);
  await hands.openAnother();
  await sheet.release();
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  assert.equal(await sheet.see('#confirm-modal-ok'), null, 'no question comes');
  await hands.anotherStays();
});

// ------------------------------------------------------------------ health: what the household tracks

const HEALTH = '/settings/modules/health';
const TYPES = '/health/prevention/types';
const LIST = '#health-prevention-types-list';
const FLU = { id: 3, name: 'Grippe <b>jährlich</b>', kind: 'vaccination', icon: 'syringe', default_interval_months: 12 };
const TETANUS = { id: 4, name: 'Tetanus', kind: 'vaccination', icon: 'shield-check', default_interval_months: 120 };
const EYES = { id: 5, name: 'Augen', kind: 'checkup', icon: null, default_interval_months: 18 };
const ONCE = { id: 6, name: 'Masern', kind: 'vaccination', icon: 'syringe', default_interval_months: null };

/** Opens the health sheet with these kinds of prevention. @param {object[]} types */
async function openHealth(types) {
  sheet.answer(`GET ${TYPES}`, { data: types });
  await hands.open(HEALTH);
}

/** The rows of the list: name, the line below it, the name of its button. */
const typeRows = () => sheet.page.$$eval(`${LIST} .list-row`, (rows) => rows.map((row) => [
  row.querySelector('.list-row__name')?.textContent?.trim(),
  row.querySelector('.list-row__meta')?.textContent?.replace(/\s+/g, ' ').trim(),
  row.querySelector('button')?.getAttribute('aria-label'),
]));

/** Opens the dialog of a kind, or of a new one. @param {number} [id] */
async function openType(id) {
  await sheet.click(id ? `${LIST} [data-edit-type="${id}"]` : '#health-prevention-add-type');
  await sheet.until('the dialog stands', () => document.querySelector('dialog[open] #health-prevention-type-form'));
}

test('a kind of prevention reads as name, sort and rhythm: years as years, none as once (#1256)', async () => {
  await openHealth([]);
  assert.equal((await sheet.see(LIST))?.text, await sheet.t('settings.healthPreventionTypesEmpty'));

  await openHealth([FLU, TETANUS, EYES, ONCE]);
  const vaccination = await sheet.t('settings.healthPreventionKind.vaccination');
  const checkup = await sheet.t('settings.healthPreventionKind.checkup');
  const years = (/** @type {number} */ count) => sheet.t('settings.healthPreventionIntervalYears', { count });
  const edit = (/** @type {{ name: string }} */ { name }) => sheet.t('common.editNamed', { name });
  assert.deepEqual(await typeRows(), [
    [FLU.name, `${vaccination} · ${await years(1)}`, await edit(FLU)],
    [TETANUS.name, `${vaccination} · ${await years(10)}`, await edit(TETANUS)],
    [EYES.name, `${checkup} · ${await sheet.t('settings.healthPreventionIntervalMonths', { count: 18 })}`, await edit(EYES)],
    [ONCE.name, `${vaccination} · ${await sheet.t('settings.healthPreventionOneOff')}`, await edit(ONCE)],
  ]);
  const icons = await sheet.page.$$eval(`${LIST} .settings-prevention-type__name [data-lucide]`, (all) => all.map((el) => el.getAttribute('data-lucide')));
  assert.deepEqual(icons, ['syringe', 'shield-check', 'syringe', 'syringe'], 'without a sign of its own the syringe');
});

test('a new kind is sent as typed, in months, and stands in the list with the next answer', async () => {
  await openHealth([]);
  sheet.answer(`POST ${TYPES}`, { data: { id: 9 } }, 201);
  await openType();
  assert.equal(await sheet.see('dialog[open] [data-action="delete"]'), null, 'nothing to delete yet');
  await sheet.fill('#hpt-name', '  Zeckenimpfung ');
  await sheet.fill('#hpt-interval', '3');
  await sheet.choose('#hpt-interval-unit', 'years');
  sheet.answer(`GET ${TYPES}`, { data: [{ ...FLU, id: 9, name: 'Zeckenimpfung', default_interval_months: 36 }] });
  sheet.takeRequests();
  await sheet.submit('#health-prevention-type-form');
  assert.deepEqual((await sheet.writes()).map(({ method, path, body }) => [method, path, body]),
    [['POST', TYPES, { name: 'Zeckenimpfung', kind: 'vaccination', icon: 'syringe', default_interval_months: 36 }]]);
  await hands.told('settings.healthPreventionTypeSaved');
  await hands.dialogGone();
  await sheet.until('the new one stands in the list', (sel) => document.querySelectorAll(`${sel} .list-row`).length === 1, LIST);
  assert.equal((await typeRows())[0][0], 'Zeckenimpfung');

  // Without a rhythm none is sent.
  await openType();
  await sheet.fill('#hpt-name', 'Einmal');
  await sheet.choose('#hpt-kind', 'checkup');
  await sheet.submit('#health-prevention-type-form');
  assert.deepEqual((await sheet.writes())[0].body, { name: 'Einmal', kind: 'checkup', icon: 'syringe' });
  await hands.dialogGone();
});

test('a wrong entry is named at its field and nothing is sent (R21)', async () => {
  await openHealth([]);
  await openType();
  const NAME = '#hpt-name';
  const INTERVAL = '#hpt-interval';
  await sheet.fill(INTERVAL, '601');
  await sheet.submit('#health-prevention-type-form');
  await sheet.until('the name is asked for', (sel) => document.querySelector(sel)?.getAttribute('aria-invalid') === 'true', NAME);
  assert.ok(await sheet.fieldError(NAME));
  assert.equal(await sheet.fieldError(INTERVAL), await sheet.t('settings.healthPreventionTypeIntervalInvalid'));

  await sheet.fill(NAME, '   ');
  await sheet.fill(INTERVAL, '51');
  await sheet.choose('#hpt-interval-unit', 'years');
  await sheet.submit('#health-prevention-type-form');
  await sheet.until('blanks are no name', (sel) => document.querySelector(sel)?.getAttribute('aria-invalid') === 'true', NAME);
  assert.equal(await sheet.fieldError(NAME), await sheet.t('settings.healthPreventionTypeNameRequired'));
  assert.equal(await sheet.fieldError(INTERVAL), await sheet.t('settings.healthPreventionTypeIntervalInvalid'), '51 years are more than 600 months');
  assert.deepEqual(sheet.takeWrites(), []);
  await sheet.click('dialog[open] [data-action="cancel"]');
  await hands.dialogGone();
});

test('editing starts from what is stored; an emptied rhythm is sent as none', async () => {
  await openHealth([TETANUS, EYES]);
  await openType(TETANUS.id);
  const values = async () => Promise.all(['#hpt-name', '#hpt-kind', '#hpt-interval', '#hpt-interval-unit', '#hpt-icon'].map(async (sel) => (await sheet.see(sel))?.value));
  assert.deepEqual(await values(), ['Tetanus', 'vaccination', '10', 'years', 'shield-check']);
  sheet.answer(`PATCH ${TYPES}/${TETANUS.id}`, { data: {} });
  await sheet.fill('#hpt-interval', '');
  await sheet.submit('#health-prevention-type-form');
  assert.deepEqual((await sheet.writes()).map(({ method, path, body }) => [method, path, body]),
    [['PATCH', `${TYPES}/${TETANUS.id}`, { name: 'Tetanus', kind: 'vaccination', icon: 'shield-check', default_interval_months: null }]]);
  await hands.told('settings.healthPreventionTypeSaved');
  await hands.dialogGone();

  await openType(EYES.id);
  assert.deepEqual(await values(), ['Augen', 'checkup', '18', 'months', 'syringe']);
  await sheet.click('dialog[open] [data-action="cancel"]');
  await hands.dialogGone();
});

test('a refused save keeps the dialog; a kind that is gone closes it and brings the list anew (#1909)', async () => {
  await openHealth([TETANUS, EYES]);
  await openType(TETANUS.id);
  sheet.answer(`PATCH ${TYPES}/${TETANUS.id}`, refusal(), 500);
  await sheet.submit('#health-prevention-type-form');
  await hands.failedToast();
  await hands.usable('dialog[open] [type="submit"]');
  assert.ok(await sheet.see('dialog[open] #hpt-name'), 'what was typed stays');

  sheet.answer(`PATCH ${TYPES}/${TETANUS.id}`, refusal('health_prevention_type_not_found', 404), 404);
  sheet.answer(`GET ${TYPES}`, { data: [EYES] });
  await sheet.submit('#health-prevention-type-form');
  await hands.failedToast();
  await hands.dialogGone();
  await sheet.until('the list came anew', (sel) => document.querySelectorAll(`${sel} .list-row`).length === 1, LIST);
  assert.equal((await typeRows())[0][0], 'Augen');
});

test('deleting asks first; one that another admin deleted before counts as done (#1909)', async () => {
  await openHealth([TETANUS, EYES]);
  await openType(TETANUS.id);
  await sheet.click('dialog[open] [data-action="delete"]');
  const question = await hands.answered(false);
  assert.ok(question.includes(await sheet.t('settings.healthPreventionDeleteTypeConfirm')), question);
  assert.deepEqual(sheet.takeWrites(), []);
  assert.ok(await sheet.see('dialog[open] #health-prevention-type-form'), '"no" leads back to the form');

  sheet.answer(`DELETE ${TYPES}/${TETANUS.id}`, refusal('health_prevention_type_not_found', 404), 404);
  sheet.answer(`GET ${TYPES}`, { data: [EYES] });
  await sheet.click('dialog[open] [data-action="delete"]');
  await hands.answered(true);
  assert.deepEqual((await sheet.writes()).map(({ method, path }) => `${method} ${path}`), [`DELETE ${TYPES}/${TETANUS.id}`]);
  await hands.told('settings.healthPreventionTypeDeleted');
  await hands.dialogGone();
  await sheet.until('the row is gone', (sel) => document.querySelectorAll(`${sel} .list-row`).length === 1, LIST);
});

const saveIt = () => sheet.submit('#health-prevention-type-form');
const deleteIt = async () => { await sheet.click('dialog[open] [data-action="delete"]'); await hands.answered(true); };
for (const [outcome, start, answer, told] of /** @type {Array<[string, () => Promise<unknown>, () => void, () => Promise<unknown>]>} */ ([
  ['deleted', deleteIt, () => sheet.answer(`DELETE ${TYPES}/${TETANUS.id}`, { data: {} }), () => hands.told('settings.healthPreventionTypeDeleted')],
  ['saved', saveIt, () => sheet.answer(`PATCH ${TYPES}/${TETANUS.id}`, { data: TETANUS }), () => hands.told('settings.healthPreventionTypeSaved')],
  ['gone', saveIt, () => sheet.answer(`PATCH ${TYPES}/${TETANUS.id}`, refusal('health_prevention_type_not_found', 404), 404), () => hands.failedToast()],
])) {
  test(`a late answer (${outcome}) closes its own dialog, not the one that is open by then (#1997)`, async () => {
    await openHealth([TETANUS]);
    await openType(TETANUS.id);
    answer();
    await sheet.hold(`${TYPES}/${TETANUS.id}`);
    await start();
    await sheet.until('the call is on its way', () => /** @type {any} */ (window).__settingsHeld() === 1);
    await hands.openAnother();
    await sheet.release();
    await told();
    await hands.anotherStays();
  });
}

test('the sign of a kind is picked from the icons (#873)', async () => {
  await openHealth([TETANUS]);
  await sheet.page.addScriptTag({ url: '/lucide.min.js' }); // the picker draws from the stock
  await openType(TETANUS.id);
  const shown = () => sheet.page.$$eval('#hpt-icon-trigger [data-lucide]', (all) => all.map((el) => el.getAttribute('data-lucide')));
  assert.deepEqual(await shown(), ['shield-check']);
  await sheet.click('#hpt-icon-trigger');
  await sheet.until('the picker stands', () => document.querySelector('dialog[open] [data-icon="pill"]'));
  await sheet.click('dialog[open] [data-icon="pill"]');
  await sheet.until('the sign is taken over', () => /** @type {HTMLInputElement} */ (document.querySelector('#hpt-icon'))?.value === 'pill');
  assert.deepEqual(await shown(), ['pill']);
  await discard();
  await sheet.page.evaluate(() => { Reflect.deleteProperty(window, 'lucide'); });
});

// ------------------------------------------------------------------ kitchen: meals and recipe services

const KITCHEN = '/settings/modules/kitchen';
const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'];
const STATUS = '/recipe-providers/status';
const ACCOUNTS = '/recipe-providers/accounts';
const SERVICE = { id: 7, provider: 'mealie', name: 'Küche', baseUrl: 'https://mealie.example', externalUrl: null, enabled: 1, lastSync: null, lastError: null, recipeCount: 3 };

/** Opens the kitchen sheet. @param {object} [preferences] @param {object[]} [services] */
async function openKitchen(preferences = {}, services = []) {
  sheet.answer(`GET ${STATUS}`, { data: services });
  await hands.open(KITCHEN, preferences);
}
const meal = (/** @type {string} */ type) => `#meal-type-toggles input[value="${type}"]`;
const mealName = (/** @type {string} */ type) => `#meal-name-${type}`;
const shownMeals = () => sheet.page.$$eval('#meal-type-toggles input', (all) => all.map((el) => /** @type {HTMLInputElement} */ (el)).filter((el) => el.checked).map((el) => el.value));

test('the meals that show are one list; the last one cannot go, and a failure puts them back', async () => {
  await openKitchen();
  assert.deepEqual(await shownMeals(), MEALS, 'without a choice all four');
  assert.equal(await hands.named(meal('lunch')), await sheet.t('meals.typeLunch'));

  await openKitchen({ visible_meal_types: ['lunch', 'dinner'] });
  assert.deepEqual(await shownMeals(), ['lunch', 'dinner']);
  hands.savesAs();
  await sheet.click(meal('dinner'));
  assert.deepEqual(await hands.saved(), { visible_meal_types: ['lunch'] });
  await hands.told('settings.mealTypesSaved');
  await hands.usable(meal('dinner'));

  await sheet.click(meal('lunch'));
  assert.deepEqual(await sheet.toast(), ['danger', await sheet.t('settings.mealTypesMinOne')]);
  assert.deepEqual([await shownMeals(), sheet.takeWrites()], [['lunch'], []]);

  hands.refuses();
  await sheet.click(meal('snack'));
  assert.deepEqual(await hands.saved(), { visible_meal_types: ['lunch', 'snack'] });
  await hands.failedToast();
  await hands.usable(meal('snack'));
  assert.deepEqual(await shownMeals(), ['lunch'], 'what is stored, not what stood first');
});

test('a meal carries the name of the household; all four are sent together, trimmed (#1058)', async () => {
  await openKitchen({ meal_type_names: { lunch: 'Mittags & "mehr"' } });
  const values = () => Promise.all(MEALS.map(async (type) => (await sheet.see(mealName(type)))?.value));
  assert.deepEqual(await values(), ['', 'Mittags & "mehr"', '', '']);
  const field = await sheet.see(mealName('dinner'));
  assert.deepEqual([field?.attrs.placeholder, field?.attrs.maxlength, await hands.named(mealName('dinner'))], [await sheet.t('meals.typeDinner'), '40', await sheet.t('meals.typeDinner')], 'the word of the app stands beside and in the empty field');

  hands.savesAs();
  await sheet.fill(mealName('dinner'), '  Abendbrot ');
  assert.deepEqual(await hands.saved(), { meal_type_names: { breakfast: '', lunch: 'Mittags & "mehr"', dinner: 'Abendbrot', snack: '' } });
  await hands.told('settings.mealTypeNamesSaved');
  await hands.usable(mealName('dinner'));
  assert.equal((await sheet.see(mealName('dinner')))?.value, 'Abendbrot', 'the field shows what is stored');

  hands.refuses();
  await sheet.fill(mealName('dinner'), 'Znacht');
  await hands.saved();
  await hands.failedToast();
  await hands.usable(mealName('dinner'));
  assert.deepEqual(await values(), ['', 'Mittags & "mehr"', 'Abendbrot', '']);
});

const mealTime = (/** @type {string} */ type) => `#meal-time-${type}`;

test('a meal slot shows the time that holds; a change sends every time that differs from the built-in one (#2676)', async () => {
  // The router registers <yuvomi-datepicker> for every page (test/router-components.js); this harness has no router.
  await sheet.page.evaluate("import('/components/datepicker/index.js')");
  await openKitchen({ meal_type_times: { lunch: '13:00' } });
  const times = () => Promise.all(MEALS.map(async (type) => (await sheet.see(mealTime(type)))?.value));
  assert.deepEqual(await times(), ['08:00', '13:00', '18:30', '15:30'], 'the household time, else the built-in one');

  hands.savesAs();
  await sheet.fill(mealTime('dinner'), '17:30');
  assert.deepEqual(await hands.saved(), { meal_type_times: { lunch: '13:00', dinner: '17:30' } });
  await hands.told('settings.mealTypeTimesSaved');

  // The built-in time again is the way back: the slot is no longer sent.
  hands.savesAs();
  await sheet.fill(mealTime('lunch'), '12:30');
  assert.deepEqual(await hands.saved(), { meal_type_times: { dinner: '17:30' } });
  await hands.told('settings.mealTypeTimesSaved');

  hands.refuses();
  await sheet.fill(mealTime('dinner'), '19:00');
  assert.deepEqual(await hands.saved(), { meal_type_times: { dinner: '19:00' } });
  await hands.failedToast();
  await sheet.until('the field shows what holds', (sel) => /** @type {any} */ (document.querySelector(sel))?.value === '17:30', mealTime('dinner'));
  assert.deepEqual(await times(), ['08:00', '12:30', '17:30', '15:30']);

  // An emptied field is no time: it shows the one that holds and sends nothing.
  await sheet.fill(mealTime('dinner'), '');
  assert.equal((await sheet.see(mealTime('dinner')))?.value, '17:30');
  assert.deepEqual(sheet.takeWrites(), []);
});

test('meal slot times go one after the other; the fields show what the server holds after the last answer (#2676)', async () => {
  await sheet.page.evaluate("import('/components/datepicker/index.js')");
  await openKitchen();
  const hint = await sheet.see('#meal-type-times + .form-hint');
  assert.ok(hint?.text.includes('08:00') && hint.text.includes('18:30'), `the hint names the built-in times: ${hint?.text}`);

  const held = await hands.gate('/preferences', 'PUT');
  await sheet.fill(mealTime('breakfast'), '07:00');
  await held.waiting(1);
  // The second waits in the page for the first answer: it carries the breakfast along.
  await sheet.fill(mealTime('lunch'), '13:00');
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  assert.equal(await held.count(), 1, 'the second request has not gone out yet');
  hands.refuses();
  await held.passOne();
  await held.waiting(1);
  hands.savesAs();
  await held.passOne();
  const [refused, taken] = await sheet.writes(2);
  assert.deepEqual(refused.body, { meal_type_times: { breakfast: '07:00' } });
  assert.deepEqual(taken.body, { meal_type_times: { breakfast: '07:00', lunch: '13:00' } });
  await held.open();
  await sheet.until('the fields show what the server holds', (b, l) => /** @type {any} */ (document.querySelector(b))?.value === '07:00'
    && /** @type {any} */ (document.querySelector(l))?.value === '13:00', mealTime('breakfast'), mealTime('lunch'));

  // The next change builds on that, not on the refused state.
  await hands.quiet();
  await sheet.takeToasts();
  hands.savesAs();
  await sheet.fill(mealTime('dinner'), '17:30');
  assert.deepEqual(await hands.saved(), { meal_type_times: { breakfast: '07:00', lunch: '13:00', dinner: '17:30' } });
});

test('the time panel reports hour and minute apart: a refused hour leaves the open panel alone (#2676)', async () => {
  await sheet.page.evaluate("import('/components/datepicker/index.js')");
  await openKitchen();
  const held = await hands.gate('/preferences', 'PUT');
  const option = (/** @type {string} */ part, /** @type {string} */ value) => `.ydp-popover .ydp-time__list[data-part="${part}"] [data-value="${value}"]`;
  await sheet.page.click(`${mealTime('dinner')} .ydp__trigger`);
  await sheet.until('the panel opens', (sel) => document.querySelector(sel), option('hour', '17'));

  hands.refuses();
  await sheet.page.click(option('hour', '17'));
  await held.waiting(1);
  await held.passOne();
  await hands.failedToast();
  hands.savesAs();
  await sheet.page.click(option('minute', '45'));
  await held.waiting(1);
  await held.passOne();
  const [hour, minute] = await sheet.writes(2);
  assert.deepEqual(hour.body, { meal_type_times: { dinner: '17:30' } });
  assert.deepEqual(minute.body, { meal_type_times: { dinner: '17:45' } }, 'the minute lands on the hour picked, not on the one that holds');
  await held.open();
});

test('a time panel closed after a refused hour shows the time that holds again (#2676)', async () => {
  await sheet.page.evaluate("import('/components/datepicker/index.js')");
  await openKitchen();
  const option = (/** @type {string} */ part, /** @type {string} */ value) => `.ydp-popover .ydp-time__list[data-part="${part}"] [data-value="${value}"]`;
  await sheet.page.click(`${mealTime('dinner')} .ydp__trigger`);
  await sheet.until('the panel opens', (sel) => document.querySelector(sel), option('hour', '17'));

  hands.refuses();
  await sheet.page.click(option('hour', '17'));
  assert.deepEqual(await hands.saved(), { meal_type_times: { dinner: '17:30' } });
  await hands.failedToast();
  assert.equal((await sheet.see(mealTime('dinner')))?.value, '17:30', 'while the panel is open, the field keeps the hour picked');
  await sheet.page.keyboard.press('Escape');
  await sheet.until('the field shows what holds', (sel) => /** @type {any} */ (document.querySelector(sel))?.value === '18:30', mealTime('dinner'));
  assert.deepEqual(sheet.takeWrites(), []);
});

test('a time refused after Enter is not sent again by leaving the field, only by another Enter (#2676)', async () => {
  await sheet.page.evaluate("import('/components/datepicker/index.js')");
  await openKitchen();
  const typed = `${mealTime('dinner')} .ydp__input`;
  await sheet.page.evaluate((sel) => { const input = /** @type {HTMLInputElement} */ (document.querySelector(sel)); input.focus(); input.select(); }, typed);
  await sheet.page.keyboard.type('17:30');
  hands.refuses();
  await sheet.page.keyboard.press('Enter');
  assert.deepEqual(await hands.saved(), { meal_type_times: { dinner: '17:30' } });
  await hands.failedToast();

  await sheet.page.evaluate((sel) => /** @type {HTMLElement} */ (document.querySelector(sel))?.blur(), typed);
  await sheet.until('the field shows what holds', (sel) => /** @type {any} */ (document.querySelector(sel))?.value === '18:30', mealTime('dinner'));
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  assert.deepEqual(sheet.takeWrites(), [], 'leaving the field is no second try');

  await sheet.page.evaluate((sel) => { const input = /** @type {HTMLInputElement} */ (document.querySelector(sel)); input.focus(); input.select(); }, typed);
  await sheet.page.keyboard.type('17:30');
  hands.savesAs();
  await sheet.page.keyboard.press('Enter');
  assert.deepEqual(await hands.saved(), { meal_type_times: { dinner: '17:30' } });
});

test('half a time typed is not sent when the focus moves on to the clock of the same field (#2676)', async () => {
  await sheet.page.evaluate("import('/components/datepicker/index.js')");
  await openKitchen();
  const typed = `${mealTime('dinner')} .ydp__input`;
  await sheet.page.evaluate((sel) => { const input = /** @type {HTMLInputElement} */ (document.querySelector(sel)); input.focus(); input.select(); }, typed);
  await sheet.page.keyboard.type('1');
  await sheet.page.evaluate((sel) => /** @type {HTMLElement} */ (document.querySelector(sel))?.focus(), `${mealTime('dinner')} .ydp__trigger`);
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  assert.deepEqual(sheet.takeWrites(), []);
});

test('after a refused Enter, the focus going into the time panel leaves the typed hour for the minute picked there (#2676)', async () => {
  await sheet.page.evaluate("import('/components/datepicker/index.js')");
  await openKitchen();
  const typed = `${mealTime('dinner')} .ydp__input`;
  const option = (/** @type {string} */ part, /** @type {string} */ value) => `.ydp-popover .ydp-time__list[data-part="${part}"] [data-value="${value}"]`;
  await sheet.page.evaluate((sel) => { const input = /** @type {HTMLInputElement} */ (document.querySelector(sel)); input.focus(); input.select(); }, typed);
  await sheet.page.keyboard.type('17:30');
  hands.refuses();
  await sheet.page.keyboard.press('Enter');
  assert.deepEqual(await hands.saved(), { meal_type_times: { dinner: '17:30' } });
  await hands.failedToast();

  await sheet.page.keyboard.press('ArrowDown');
  await sheet.until('the panel opens', (sel) => document.querySelector(sel), option('minute', '45'));
  assert.equal((await sheet.see(mealTime('dinner')))?.value, '17:30', 'the field keeps the typed time while the panel is open');
  assert.deepEqual(sheet.takeWrites(), []);
  hands.savesAs();
  await sheet.page.evaluate((sel) => /** @type {HTMLElement} */ (document.querySelector(sel)).click(), option('minute', '45'));
  assert.deepEqual(await hands.saved(), { meal_type_times: { dinner: '17:45' } });
});

test('the recipe services: none says so, one shows its state, one that does not load offers a retry', async () => {
  const LIST_OF_SERVICES = '#recipe-provider-accounts';
  await openKitchen();
  assert.equal((await sheet.see(LIST_OF_SERVICES))?.text, await sheet.t('settings.recipeProvidersEmptyState'));

  await openKitchen({}, [SERVICE, { ...SERVICE, id: 8, provider: 'tandoor', name: 'Zweite <i>Küche</i>', enabled: 0, lastSync: '2026-10-19T08:00:00Z' }]);
  const cards = await sheet.page.$$eval(`${LIST_OF_SERVICES} article`, (all) => all.map((el) => ({
    title: el.querySelector('h3')?.textContent, status: el.querySelector('.settings-status-summary__status')?.textContent,
    details: [...el.querySelectorAll('li')].map((li) => li.textContent), buttons: [...el.querySelectorAll('button')].map((b) => b.textContent?.trim()),
  })));
  const texts = async (/** @type {string[]} */ ...keys) => Promise.all(keys.map((key) => sheet.t(key)));
  const [sync, link, off, on, remove, never, connected, not] = await texts('settings.syncNow', 'settings.recipeProviderEditLink', 'settings.recipeProviderDisable', 'settings.recipeProviderEnable', 'common.delete', 'settings.neverSynced', 'settings.connected', 'settings.notConnected');
  assert.deepEqual(cards[0], { title: 'Küche', status: not, details: ['Mealie', never, SERVICE.baseUrl], buttons: [sync, link, off, remove] });
  assert.deepEqual([cards[1].title, cards[1].status, cards[1].details[0], cards[1].buttons], ['Zweite <i>Küche</i>', connected, 'Tandoor', [sync, link, on, remove]]);
  assert.notEqual(cards[1].details[1], never);

  sheet.answer(`GET ${STATUS}`, refusal(), 500);
  await sheet.open(KITCHEN, { role: 'admin' });
  const alert = await sheet.see(`${LIST_OF_SERVICES} [role="alert"]`);
  assert.ok(alert?.shown && !alert.text.includes('SERVER TEXT'));
  sheet.answer(`GET ${STATUS}`, { data: [SERVICE] });
  await sheet.click(`${LIST_OF_SERVICES} button`);
  await sheet.until('the service came', () => document.querySelector('#recipe-provider-accounts article'));
});

test('a service is switched on or off and removed from its card; a removal names what goes with it', async () => {
  await openKitchen({}, [SERVICE]);
  sheet.answer(`PATCH ${ACCOUNTS}/7`, { data: {} });
  sheet.answer(`GET ${STATUS}`, { data: [{ ...SERVICE, enabled: 0 }] });
  await sheet.click('#recipe-provider-accounts button', await sheet.t('settings.recipeProviderDisable'));
  assert.deepEqual((await sheet.writes()).map(({ method, path, body }) => [method, path, body]), [['PATCH', `${ACCOUNTS}/7`, { enabled: false }]]);
  const enable = await sheet.t('settings.recipeProviderEnable');
  await sheet.until('the card offers the way back', (words) => [...document.querySelectorAll('#recipe-provider-accounts button')].some((b) => b.textContent?.trim() === words), enable);

  sheet.answer(`DELETE ${ACCOUNTS}/7`, { data: {} });
  await sheet.click('#recipe-provider-accounts button', await sheet.t('common.delete'));
  const question = await hands.answered(false);
  assert.ok(question.includes(await sheet.t('settings.disconnectAccountConfirmTitle', { name: 'Küche' })), question);
  assert.ok(question.includes(await sheet.t('settings.recipeProviderDeleteAccountConfirm', { count: 3 })), question);
  assert.deepEqual(sheet.takeWrites(), []);
  sheet.answer(`GET ${STATUS}`, { data: [] });
  await sheet.click('#recipe-provider-accounts button', await sheet.t('common.delete'));
  await hands.answered(true);
  assert.deepEqual((await sheet.writes()).map(({ method, path }) => `${method} ${path}`), [`DELETE ${ACCOUNTS}/7`]);
  await hands.told('settings.recipeProviderAccountDeleted');
  await sheet.says('#recipe-provider-accounts', await sheet.t('settings.recipeProvidersEmptyState'));
});

const ADD = '#recipe-provider-add-form';
/** Opens the dialog of a new service and fills it. @param {Record<string, string>} [fields] */
async function openAdd(fields = {}) {
  await sheet.click('#recipe-provider-add-account-btn');
  await sheet.until('the dialog stands', (sel) => document.querySelector(`dialog[open] ${sel}`), ADD);
  for (const [field, text] of Object.entries({ name: 'Küche', url: 'https://mealie.example', token: 'test-token', ...fields })) await sheet.fill(`#recipe-provider-${field}`, text);
}
const discard = () => sheet.until('the dialog is left', (sel) => {
  if (!document.querySelector('dialog[open]')) return true;
  /** @type {HTMLElement | null} */ (document.querySelector('dialog[open] #confirm-modal-ok') ?? document.querySelector(sel))?.click();
  return false;
}, 'dialog[open] :is([id$="-cancel"], [data-action="cancel"])');

test('a new service: the hints follow its kind, name, address and token are needed, the rest is sent as typed', async () => {
  await openKitchen();
  await openAdd({ name: ' ' });
  const hints = async () => [await sheet.described('#recipe-provider-external-url'), await sheet.described('#recipe-provider-token')];
  assert.deepEqual(await hints(), [[await sheet.t('settings.recipeProviderExternalUrlHint', { provider: 'Mealie' })], [await sheet.t('settings.recipeProviderTokenHintMealie')]]);
  await sheet.choose('#recipe-provider-select', 'tandoor');
  assert.deepEqual(await hints(), [[await sheet.t('settings.recipeProviderExternalUrlHint', { provider: 'Tandoor' })], [await sheet.t('settings.recipeProviderTokenHintTandoor')]]);
  assert.equal((await sheet.see('#recipe-provider-token'))?.attrs.type, 'password');

  await sheet.submit(ADD);
  await sheet.says('#recipe-provider-add-error', await sheet.t('common.requiredFields'));
  assert.deepEqual(sheet.takeWrites(), []);

  sheet.answer(`POST ${ACCOUNTS}`, { data: { id: 7 } }, 201);
  sheet.answer(`GET ${STATUS}`, { data: [SERVICE] });
  await sheet.fill('#recipe-provider-name', ' Küche ');
  await sheet.fill('#recipe-provider-external-url', ' https://cook.example ');
  await sheet.submit(ADD);
  assert.deepEqual((await sheet.writes()).map(({ method, path, body }) => [method, path, body]),
    [['POST', ACCOUNTS, { provider: 'tandoor', name: 'Küche', base_url: 'https://mealie.example', external_url: 'https://cook.example', api_token: 'test-token' }]]);
  await hands.told('settings.recipeProviderAccountAdded');
  await hands.dialogGone();
  await sheet.until('the card came', () => document.querySelector('#recipe-provider-accounts article'));
});

test('a late answer to a new service closes its own dialog, not the one that is open by then (#1997)', async () => {
  await openKitchen();
  await openAdd();
  sheet.answer(`POST ${ACCOUNTS}`, { data: { id: 7 } }, 201);
  await sheet.hold(ACCOUNTS);
  await sheet.submit(ADD);
  await sheet.until('the save is on its way', () => /** @type {any} */ (window).__settingsHeld() === 1);
  await hands.openAnother();
  await sheet.release();
  await hands.told('settings.recipeProviderAccountAdded');
  await hands.anotherStays();
});

test('a refused service or link says the sentence of its case in the dialog, never the text of the server (#1909)', async () => {
  await openKitchen({}, [SERVICE]);
  await openAdd();
  for (const [reason, status, key] of /** @type {Array<[string | undefined, number, string]>} */ ([
    ['recipe_providers_url_invalid', 400, 'settings.recipeProviderErrorUrlInvalid'],
    ['recipe_providers_external_url_invalid', 400, 'settings.recipeProviderErrorExternalUrlInvalid'],
    ['recipe_providers_private_network', 400, 'settings.recipeProviderErrorPrivateNetwork'],
    ['recipe_providers_connection_failed', 502, 'settings.recipeProviderErrorConnectionFailed'],
    ['recipe_providers_account_exists', 409, 'settings.recipeProviderErrorAccountExists'],
    [undefined, 400, 'common.errorGeneric'],
  ])) {
    sheet.answer(`POST ${ACCOUNTS}`, refusal(reason, status), status);
    await sheet.submit(ADD);
    await sheet.says('#recipe-provider-add-error', await sheet.t(key));
  }
  assert.equal((await sheet.see('#recipe-provider-name'))?.value, 'Küche', 'what was typed stays');
  await discard();

  const LINK = '#recipe-provider-link-form';
  await sheet.click('#recipe-provider-accounts button', await sheet.t('settings.recipeProviderEditLink'));
  await sheet.until('the link dialog stands', (sel) => document.querySelector(`dialog[open] ${sel}`), LINK);
  sheet.answer(`PATCH ${ACCOUNTS}/7`, refusal('recipe_providers_external_url_invalid'), 400);
  await sheet.fill('#recipe-provider-link-external-url', ' cook.example ');
  sheet.takeRequests();
  await sheet.submit(LINK);
  assert.deepEqual((await sheet.writes())[0].body, { external_url: 'cook.example' });
  await sheet.says('#recipe-provider-link-error', await sheet.t('settings.recipeProviderErrorExternalUrlInvalid'));

  // The service is gone: nothing is left to change, the list comes anew.
  sheet.answer(`PATCH ${ACCOUNTS}/7`, refusal('recipe_providers_account_not_found', 404), 404);
  sheet.answer(`GET ${STATUS}`, { data: [] });
  await sheet.submit(LINK);
  await hands.failedToast();
  await hands.dialogGone();
  await sheet.says('#recipe-provider-accounts', await sheet.t('settings.recipeProvidersEmptyState'));
});

test('a link starts from what is stored, and a late answer closes its own dialog only (#1997)', async () => {
  const LINK = '#recipe-provider-link-form';
  const URL_FIELD = '#recipe-provider-link-external-url';
  await openKitchen({}, [{ ...SERVICE, externalUrl: 'https://cook.example/?a="b"' }]);
  sheet.answer(`PATCH ${ACCOUNTS}/7`, { data: {} });
  await sheet.click('#recipe-provider-accounts button', await sheet.t('settings.recipeProviderEditLink'));
  await sheet.until('the link dialog stands', (sel) => document.querySelector(`dialog[open] ${sel}`), LINK);
  assert.equal((await sheet.see(URL_FIELD))?.value, 'https://cook.example/?a="b"');
  await sheet.hold(`${ACCOUNTS}/7`);
  await sheet.submit(LINK);
  await sheet.until('the save is on its way', () => /** @type {any} */ (window).__settingsHeld() === 1);
  await hands.openAnother();
  await sheet.release();
  await hands.told('settings.recipeProviderAccountUpdated');
  await hands.anotherStays();
});

// ------------------------------------------------------------------ calendar: length, first day of the week, holidays

const CALENDAR = '/settings/modules/calendar';
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const HOLIDAYS = '/preferences/holidays';
const COUNTRY = '#holiday-country';
const REGION = '#holiday-subdivision';
const GROUP = '#holiday-group';
const COUNTRIES = [
  { isoCode: 'AT', name: 'Austria' }, { isoCode: 'AU', name: 'Australia', schoolHolidays: false }, { isoCode: 'BE', name: 'Belgium' },
  { isoCode: 'CH', name: 'Switzerland' }, { isoCode: 'DE', name: 'Germany' }, { isoCode: 'US', name: 'United States', schoolHolidays: false },
];
const REGIONS = {
  CH: [{ isoCode: 'CH-ZH', name: 'Zürich' }, { isoCode: 'CH-BE', name: 'Bern' }],
  DE: [{ isoCode: 'DE-HE', name: 'Hessen' }, { isoCode: 'DE-BY', name: 'Bayern' }],
  AT: [{ isoCode: 'AT-W', name: 'Wien' }], AU: [], BE: [], US: [],
};
const GROUPS = { 'CH/CH-BE': [{ code: 'CH-BE-DE', name: 'Bern <deutsch>' }, { code: 'CH-BE-FR', name: 'Bern français' }], 'CH/CH-ZH': [{ code: 'CH-ZH-1', name: 'Einzige' }], BE: [{ code: 'BE-FR', name: 'Communauté française' }, { code: 'BE-NL', name: 'Vlaamse Gemeenschap' }] };
const PLACE = { holiday_country: null, holiday_subdivision: null, holiday_group: null, holiday_show_public: true, holiday_show_school: false, holiday_public_color: '#D93025', holiday_school_color: '#1A73E8', holiday_last_sync: null };

/** Opens the calendar sheet; the sources of the holidays answer. @param {object} [preferences] */
async function openCalendar(preferences = {}) {
  sheet.answer(`GET ${HOLIDAYS}/countries`, { data: COUNTRIES });
  for (const [country, data] of Object.entries(REGIONS)) sheet.answer(`GET ${HOLIDAYS}/subdivisions/${country}`, { data });
  for (const [place, data] of Object.entries(GROUPS)) sheet.answer(`GET ${HOLIDAYS}/groups/${place}`, { data });
  sheet.answer(`POST ${HOLIDAYS}/sync`, { data: { last_sync: '2026-11-20T08:00:00Z' } });
  await hands.open(CALENDAR, { ...PLACE, ...preferences });
}
/** The options of a select. @param {string} selector */
const options = (selector) => sheet.page.$$eval(`${selector} option`, (all) => all.map((el) => el.textContent?.trim()));
const regionsCame = (/** @type {number} */ count) => sheet.until('the regions came', (sel, n) => document.querySelectorAll(`${sel} option`).length === n + 1, REGION, count);
const groupShows = (/** @type {boolean} */ shows) => sheet.until(`the group ${shows ? 'shows' : 'is gone'}`, (sel, want) => Boolean(document.querySelector(sel)?.checkVisibility()) === want, GROUP, shows);
/** What the form sends; its dates are fetched right behind it only for another place (#3575). @param {boolean} another */
async function savedForm(another) {
  hands.savesAs();
  await sheet.submit('#holidays-form');
  const [save, ...more] = await sheet.writes(another ? 2 : 1);
  await hands.quiet();
  assert.deepEqual([save, ...more, ...sheet.takeWrites()].map(({ method, path }) => `${method} ${path}`),
    ['PUT /preferences', ...(another ? [`POST ${HOLIDAYS}/sync`] : [])]);
  return save.body;
}
/** What the form sends: [country, region, group]. @param {{ another?: boolean }} [opts] */
async function savedPlace({ another = false } = {}) {
  const body = await savedForm(another);
  return [body.holiday_country, body.holiday_subdivision, body.holiday_group];
}

/** The groups the sheet asked for since the last look. */
const groupsAsked = () => sheet.takeRequests().map(({ path }) => path).filter((path) => path.includes('/groups/'));

test('the first day of the week is one of three: it saves at once, tells the open views, and goes back on a failure', async () => {
  const chosen = () => sheet.page.$$eval('#week-start-toggle [role="radio"]', (all) => all.map((el) => [/** @type {HTMLElement} */ (el).dataset.tabId, el.getAttribute('aria-checked'), el.classList.contains('is-active'), el.getAttribute('tabindex')]));
  const on = (/** @type {string} */ id) => ['monday', 'sunday', 'saturday'].map((each) => [each, String(each === id), each === id, each === id ? '0' : '-1']);
  const preview = () => sheet.page.$$eval('#week-start-preview .week-start-preview__cell', (all) => all.map((el) => [el.textContent, el.classList.contains('week-start-preview__cell--start')]));
  const from = async (/** @type {number} */ first) => Promise.all(DAYS.map(async (_day, i) => [await sheet.t(`calendar.dayShort${DAYS[(first + i) % 7]}`), i === 0]));

  await openCalendar();
  assert.deepEqual([await chosen(), await preview()], [on('monday'), await from(1)], 'without a choice Monday');
  assert.deepEqual(await sheet.page.$$eval('#week-start-toggle [role="radio"]', (all) => all.map((el) => el.textContent?.trim())),
    await Promise.all(['Monday', 'Sunday', 'Saturday'].map((day) => sheet.t(`calendar.dayLong${day}`))));
  await openCalendar({ week_start: 'saturday' });
  assert.deepEqual([await chosen(), await preview()], [on('saturday'), await from(6)]);

  await sheet.record('week-start-changed');
  hands.savesAs();
  await sheet.click('#week-start-toggle [data-tab-id="sunday"]');
  assert.deepEqual(await hands.saved(), { week_start: 'sunday' });
  await hands.told('settings.weekStartSaved');
  assert.deepEqual([await chosen(), await preview(), await sheet.heard('week-start-changed')], [on('sunday'), await from(0), [{ weekStart: 'sunday' }]]);

  hands.refuses();
  await sheet.click('#week-start-toggle [data-tab-id="monday"]');
  await hands.saved();
  await hands.failedToast();
  assert.deepEqual([await chosen(), await preview()], [on('sunday'), await from(0)]);
  assert.deepEqual([sheet.takeWrites(), (await sheet.heard('week-start-changed')).length], [[], 1], 'the way back is not saved again');
  await sheet.page.evaluate("import('/i18n.js').then(({ setWeekStart }) => setWeekStart('monday'))");
});

test('the usual length of an event saves at once and goes back on a failure; what is for me stands elsewhere (#497)', async () => {
  const LENGTH = '#calendar-default-duration';
  await openCalendar();
  assert.equal((await sheet.see(LENGTH))?.value, '60', 'without a choice an hour');
  await openCalendar({ calendar_default_duration: 45 });
  assert.equal((await sheet.see(LENGTH))?.value, '45');
  assert.deepEqual(await options(LENGTH), await Promise.all([15, 30, 45, 60, 90, 120].map((count) => sheet.t('settings.calendarDurationMinutes', { count }))));
  assert.deepEqual([await hands.named(LENGTH), await sheet.described(LENGTH)], [await sheet.t('settings.calendarDurationTitle'), [await sheet.t('settings.calendarDurationDescription')]]);

  hands.savesAs();
  await sheet.choose(LENGTH, '90');
  assert.deepEqual(await hands.saved(), { calendar_default_duration: 90 });
  await hands.told('settings.calendarDurationSaved');
  await hands.usable(LENGTH);
  hands.refuses();
  await sheet.choose(LENGTH, '15');
  await hands.saved();
  await hands.failedToast();
  await hands.usable(LENGTH);
  assert.equal((await sheet.see(LENGTH))?.value, '90', 'back to what was saved last');

  // A length the list does not offer (stored over the API) shows as the first one, also after a failure.
  await openCalendar({ calendar_default_duration: 75 });
  assert.equal((await sheet.see(LENGTH))?.value, '15');
  await sheet.choose(LENGTH, '90');
  await hands.saved();
  await hands.failedToast();
  await hands.usable(LENGTH);
  assert.equal((await sheet.see(LENGTH))?.value, '15');

  await sheet.click('#calendar-personal-link');
  assert.deepEqual((await sheet.navigated()).map(([path]) => path), ['/settings/modules/calendar?section=personal-calendar']);
});

test('the country speaks the language of the page; region and group follow it, and all is sent together (#434, #1723)', async () => {
  await openCalendar();
  await hands.usable(COUNTRY);
  assert.deepEqual(await options(COUNTRY), [await sheet.t('settings.holidayCountryPlaceholder'), 'Australien', 'Belgien', 'Deutschland', 'Österreich', 'Schweiz', 'Vereinigte Staaten']);
  const region = await sheet.see(REGION);
  assert.deepEqual([region?.disabled, (await sheet.see(GROUP))?.shown], [true, false]);

  await sheet.choose(COUNTRY, 'CH');
  await regionsCame(2);
  assert.deepEqual(await options(REGION), [await sheet.t('settings.holidaySubdivisionNone'), 'Bern', 'Zürich']);
  await hands.usable(REGION);
  await sheet.choose(REGION, 'CH-BE');
  await groupShows(true);
  assert.deepEqual(await options(GROUP), [await sheet.t('settings.holidayGroupNone'), 'Bern <deutsch>', 'Bern français']);
  await sheet.choose(GROUP, 'CH-BE-FR');

  assert.deepEqual(await savedForm(true), {
    holiday_country: 'CH', holiday_subdivision: 'CH-BE', holiday_group: 'CH-BE-FR', holiday_show_public: true, holiday_show_school: false,
    holiday_public_color: PLACE.holiday_public_color, holiday_school_color: PLACE.holiday_school_color,
  });
  await hands.told('settings.holidaySaved');

  // One group only is no choice: the picker stays away and none is sent.
  await sheet.choose(REGION, 'CH-ZH');
  await groupShows(false);
  await hands.quiet();
  assert.deepEqual(await savedPlace({ another: true }), ['CH', 'CH-ZH', null]);
  await hands.told('settings.holidaySaved');

  hands.refuses();
  await sheet.submit('#holidays-form');
  await hands.saved();
  await sheet.until('the form says it', () => document.querySelector('#holidays-form-error')?.checkVisibility());
  assert.ok(!(await sheet.see('#holidays-form-error'))?.text.includes('SERVER TEXT'));
});

test('what is stored comes back into the form; a country without regions brings its groups itself (D#1182)', async () => {
  await openCalendar({ holiday_country: 'CH', holiday_subdivision: 'CH-BE', holiday_group: 'CH-BE-DE' });
  await groupShows(true);
  const place = async () => Promise.all([COUNTRY, REGION, GROUP].map(async (sel) => (await sheet.see(sel))?.value));
  assert.deepEqual(await place(), ['CH', 'CH-BE', 'CH-BE-DE']);

  await openCalendar({ holiday_country: 'BE', holiday_group: 'BE-NL' });
  await groupShows(true);
  assert.deepEqual([await place(), (await sheet.see(REGION))?.disabled], [['BE', '', 'BE-NL'], true]);
  assert.deepEqual(await savedPlace(), ['BE', null, 'BE-NL']);

  // Another country takes the group of the old one away at once, not only with its answer.
  await sheet.hold(`${HOLIDAYS}/subdivisions/DE`);
  await sheet.choose(COUNTRY, 'DE');
  assert.equal((await sheet.see(GROUP))?.shown, false);
  await sheet.release();
  await regionsCame(2);
  await hands.quiet();
  assert.deepEqual(await savedPlace({ another: true }), ['DE', null, null]);
});

test('a source that does not answer takes nothing that is stored (PR #1186)', async () => {
  sheet.answer(`GET ${HOLIDAYS}/countries`, refusal(), 500);
  await hands.open(CALENDAR, { ...PLACE, holiday_country: 'CH', holiday_subdivision: 'CH-BE', holiday_group: 'CH-BE-FR' });
  await sheet.until('the form says it', () => document.querySelector('#holidays-form-error')?.checkVisibility());
  assert.ok(!(await sheet.see('#holidays-form-error'))?.text.includes('SERVER TEXT'));
  assert.equal((await sheet.see(COUNTRY))?.disabled, true);
  assert.deepEqual(await savedPlace(), ['CH', 'CH-BE', 'CH-BE-FR'], 'without the list of countries');

  for (const [what, call, sent] of /** @type {Array<[string, string, Array<string | null>]>} */ ([
    ['regions', `GET ${HOLIDAYS}/subdivisions/CH`, ['CH', 'CH-BE', 'CH-BE-FR']],
    ['groups', `GET ${HOLIDAYS}/groups/CH/CH-BE`, ['CH', 'CH-BE', 'CH-BE-FR']],
  ])) {
    await openCalendar();
    sheet.answer(call, refusal(), 500);
    await hands.open(CALENDAR, { ...PLACE, holiday_country: 'CH', holiday_subdivision: 'CH-BE', holiday_group: 'CH-BE-FR' });
    await hands.usable(COUNTRY);
    await hands.quiet();
    assert.equal((await sheet.see(GROUP))?.shown, what === 'regions');
    assert.deepEqual(await savedPlace(), sent, `without the ${what}`);
  }
});

test('the answer for a country that is no longer chosen is dropped', async () => {
  await openCalendar();
  await hands.usable(COUNTRY);
  await sheet.hold(`${HOLIDAYS}/subdivisions/CH`);
  await sheet.choose(COUNTRY, 'CH');
  await sheet.choose(COUNTRY, 'DE');
  await regionsCame(2);
  await sheet.release();
  await hands.quiet();
  assert.deepEqual((await options(REGION)).slice(1), ['Bayern', 'Hessen']);
});

test('the group of the country before is gone at once, and none is asked for a country that was left (PR #1186)', async () => {
  await openCalendar({ holiday_country: 'CH', holiday_subdivision: 'CH-BE', holiday_group: 'CH-BE-FR' });
  await sheet.until('the groups of Bern stand', (sel) => document.querySelector(sel)?.checkVisibility(), GROUP);
  groupsAsked();
  await sheet.hold(`${HOLIDAYS}/subdivisions/DE`);
  await sheet.choose(COUNTRY, 'DE');
  assert.equal((await sheet.see(GROUP))?.shown, false, 'before the regions of Germany came');
  await sheet.release();
  await regionsCame(2);
  assert.deepEqual(groupsAsked(), []);
});

test('a stored country that is left while its regions are on their way asks for no groups (PR #1186)', async () => {
  await sheet.hold(`${HOLIDAYS}/subdivisions/CH`);
  const opened = openCalendar({ holiday_country: 'CH', holiday_subdivision: 'CH-BE', holiday_group: 'CH-BE-FR' });
  await sheet.until('the regions of Switzerland are on their way', () => /** @type {any} */ (window).__settingsHeld() === 1);
  await sheet.choose(COUNTRY, 'DE');
  await regionsCame(2);
  await sheet.release();
  await opened;
  await hands.quiet();
  assert.deepEqual([groupsAsked(), (await options(REGION)).slice(1), (await sheet.see(GROUP))?.shown], [[], ['Bayern', 'Hessen'], false]);
});

test('a stored country without a source for school holidays asks for no groups', async () => {
  for (const country of ['AU', 'US']) {
    await openCalendar({ holiday_country: country });
    await hands.quiet();
    assert.deepEqual(groupsAsked(), [], country);
  }
});

test('the form can be saved before the list of countries is there, and takes nothing that is stored', async () => {
  await sheet.hold(`${HOLIDAYS}/countries`);
  const opened = openCalendar({ holiday_country: 'CH', holiday_subdivision: 'CH-BE', holiday_group: 'CH-BE-FR' });
  await sheet.until('the countries are on their way', () => /** @type {any} */ (window).__settingsHeld() === 1);
  assert.equal((await sheet.see(COUNTRY))?.disabled, true);
  assert.deepEqual(await savedPlace(), ['CH', 'CH-BE', 'CH-BE-FR']);
  await sheet.release();
  await opened;
});

test('a country without a source for school holidays locks that switch and gives it back afterwards (#965)', async () => {
  const SCHOOL = '#holiday-show-school';
  const state = async () => {
    const box = await sheet.see(SCHOOL);
    return [box?.checked, box?.disabled, (await sheet.see('#holiday-school-color-group'))?.shown, (await sheet.see('#holiday-school-unavailable-hint'))?.shown, (await sheet.see('#holiday-au-observance-hint'))?.shown];
  };
  await openCalendar({ holiday_country: 'DE', holiday_show_school: true });
  await regionsCame(2);
  assert.deepEqual(await state(), [true, false, true, false, false]);
  await sheet.choose(COUNTRY, 'US');
  assert.deepEqual(await state(), [false, true, false, true, false]);
  await sheet.choose(COUNTRY, 'AU');
  assert.deepEqual(await state(), [false, true, false, true, true], 'Australia keeps the real dates, and says so');
  await hands.quiet();
  assert.deepEqual(sheet.takeRequests().filter(({ path }) => path.includes('/groups/')), [], 'no groups are asked for where there is no source');
  await sheet.choose(COUNTRY, 'DE');
  assert.deepEqual(await state(), [true, false, true, false, false]);
});

test('school holidays without a region: the row asks for it, until one is chosen (#3575)', async () => {
  const asks = async () => (await sheet.see('#holiday-school-region-hint'))?.shown;
  const settles = (/** @type {boolean} */ shows) => sheet.until(`the row ${shows ? 'asks' : 'is quiet'}`, (want) => Boolean(document.querySelector('#holiday-school-region-hint')?.checkVisibility()) === want, shows);
  await openCalendar({ holiday_country: 'DE', holiday_show_school: true });
  await settles(true);
  await sheet.choose(REGION, 'DE-BY');
  await settles(false);
  await sheet.choose(REGION, '');
  await settles(true);

  // Another country: asked again there, and never where there are no school holidays or no regions.
  await sheet.choose(COUNTRY, 'US');
  await hands.quiet();
  assert.equal(await asks(), false);
  await sheet.choose(COUNTRY, 'CH');
  await settles(true);

  // Belgium has no regions, its groups take their place.
  await sheet.choose(COUNTRY, 'BE');
  await groupShows(true);
  await settles(true);
  await sheet.choose(GROUP, 'BE-FR');
  await settles(false);

  // The switch decides whether it matters, also when saving it fails.
  await openCalendar({ holiday_country: 'DE' });
  await regionsCame(2);
  await hands.quiet();
  assert.equal(await asks(), false);
  hands.savesAs();
  await sheet.click('#holiday-show-school');
  await settles(true);
  await hands.saved();
  await hands.told('settings.holidaySaved');
  await hands.usable('#holiday-show-school');
  hands.refuses();
  await sheet.click('#holiday-show-school');
  await hands.failedToast();
  await settles(true);
});

test('each layer switches at once with its own value, its colour follows, and a failure puts both back (R15)', async () => {
  for (const [box, group, key, on] of /** @type {Array<[string, string, string, boolean]>} */ ([
    ['#holiday-show-public', '#holiday-public-color-group', 'holiday_show_public', true],
    ['#holiday-show-school', '#holiday-school-color-group', 'holiday_show_school', false],
  ])) {
    await openCalendar({ holiday_country: 'DE' });
    await regionsCame(2);
    const state = async () => [(await sheet.see(box))?.checked, (await sheet.see(group))?.shown];
    assert.deepEqual(await state(), [on, on]);
    hands.savesAs();
    await sheet.click(box);
    assert.deepEqual(await hands.saved(), { [key]: !on });
    await hands.told('settings.holidaySaved');
    await hands.usable(box);
    assert.deepEqual(await state(), [!on, !on]);
    hands.refuses();
    await sheet.click(box);
    await hands.saved();
    await hands.failedToast();
    await hands.usable(box);
    assert.deepEqual(await state(), [!on, !on]);
  }
});

test('a colour is picked for each layer and goes with the form', async () => {
  await openCalendar({ holiday_country: 'DE', holiday_show_school: true });
  await regionsCame(2);
  /** @type {Record<string, string | undefined>} */
  const picked = {};
  for (const [layer, place] of /** @type {Array<[string, number]>} */ ([['public', 0], ['school', 1]])) {
    await sheet.click(`#holiday-${layer}-color-group .color-swatch:not([aria-checked="true"])`, place);
    picked[layer] = (await sheet.see(`#holiday-${layer}-color`))?.value;
  }
  assert.notEqual(picked.public, picked.school);
  assert.deepEqual([picked.public === PLACE.holiday_public_color, picked.school === PLACE.holiday_school_color], [false, false]);
  const body = await savedForm(false);
  assert.deepEqual([body.holiday_public_color, body.holiday_school_color], [picked.public, picked.school]);
});

test('the dates of another place come with saving it; a gap and a failure are said, and the place stays saved (#3575, #3621)', async () => {
  const last = async () => (await sheet.see('#holiday-last-sync-label'))?.text;
  await openCalendar({ holiday_country: 'DE' });
  await regionsCame(2);
  const never = await last();
  await sheet.choose(REGION, 'DE-HE');
  assert.deepEqual(await savedPlace({ another: true }), ['DE', 'DE-HE', null]);
  assert.deepEqual(await sheet.takeToasts(), [['success', await sheet.t('settings.holidaySaved')]]);
  assert.notEqual(await last(), never, 'the sheet says when they came');

  sheet.answer(`POST ${HOLIDAYS}/sync`, { data: { last_sync: '2026-11-20T08:00:00Z', incomplete: true } });
  await sheet.choose(REGION, 'DE-BY');
  await savedPlace({ another: true });
  const gap = ['warning', await sheet.t('settings.holidaySyncIncomplete')];
  assert.deepEqual(await sheet.takeToasts(), [['success', await sheet.t('settings.holidaySaved')], gap]);
  await sheet.click('#holiday-sync-btn');
  await sheet.writes(2);
  await hands.usable('#holiday-sync-btn');
  assert.deepEqual(await sheet.takeToasts(), [gap], 'no success over a gap');

  sheet.answer(`POST ${HOLIDAYS}/sync`, refusal(), 500);
  await sheet.choose(REGION, 'DE-HE');
  await savedPlace({ another: true });
  const [, failure] = await sheet.takeToasts();
  assert.deepEqual([failure[0], failure[1].includes('SERVER TEXT'), (await sheet.see('#holidays-form-error'))?.shown], ['danger', false, false]);
  assert.deepEqual(await savedPlace(), ['DE', 'DE-HE', null], 'the place is stored, so the next save fetches nothing');

  await openCalendar({ holiday_show_public: false });
  await hands.usable(COUNTRY);
  await sheet.choose(COUNTRY, 'DE');
  await regionsCame(2);
  assert.deepEqual(await savedPlace(), ['DE', null, null], 'without a layer there is nothing to fetch');
});

test('fetching the holidays needs a country, turns a layer on, saves first and says when it ran', async () => {
  const FETCH = '#holiday-sync-btn';
  const last = async () => (await sheet.see('#holiday-last-sync-label'))?.text;
  await openCalendar();
  await hands.usable(COUNTRY);
  const button = await sheet.see(FETCH);
  assert.deepEqual([button?.disabled, button?.attrs.title, await last()], [true, await sheet.t('settings.holidayCountryRequired'), await sheet.t('settings.holidayNeverSynced')]);

  await openCalendar({ holiday_country: 'DE', holiday_show_public: false, holiday_last_sync: '2026-10-19T08:00:00Z' });
  await regionsCame(2);
  await hands.usable(FETCH);
  const before = await last();
  assert.ok(before && before !== await sheet.t('settings.holidayNeverSynced'));
  hands.savesAs();
  sheet.answer(`POST ${HOLIDAYS}/sync`, { data: { last_sync: '2026-11-20T08:00:00Z' } });
  await hands.quiet();
  sheet.takeRequests();
  await sheet.click(FETCH);
  const [save, fetched] = await sheet.writes(2);
  assert.deepEqual([save.path, save.body.holiday_country, save.body.holiday_show_public, save.body.holiday_show_school, fetched.path], ['/preferences', 'DE', true, false, `${HOLIDAYS}/sync`]);
  await hands.told('settings.holidaySynced');
  assert.equal((await sheet.see('#holiday-show-public'))?.checked, true, 'without a layer there would be nothing to fetch');
  assert.ok((await sheet.see('#holiday-public-color-group'))?.shown);
  assert.notEqual(await last(), before);
  await hands.usable(FETCH);

  const after = await last();
  sheet.answer(`POST ${HOLIDAYS}/sync`, refusal(), 500);
  await sheet.click(FETCH);
  await hands.failedToast();
  await hands.usable(FETCH);
  assert.equal(await last(), after);
});
