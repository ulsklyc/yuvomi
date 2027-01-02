/**
 * Module: behaviour tests of the sheets that list the modules (Phase 4, R1 modules)
 * Purpose: what modules-navigation, -active and -install (public/settings/pages/) show, send and
 *          tell the shell. Written against the sheets before their redraw with lit-html, so that
 *          the redraw changes no expectation.
 *
 * Run: npm run test:settings-module-lists-browser (builds the browser-test layout first)
 * Dependencies: test/settings-sheet-harness.js, test/settings-module-hands.js, test/document-guards-harness.js
 */

import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './document-guards-harness.js';
import { openSheetPage, refusal, PREFERENCES } from './settings-sheet-harness.js';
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
  // The frame brings no icons of its own; whether a sheet draws them is a case here.
  for (const url of ['/lucide.min.js', '/lucide-scope.js']) await sheet.page.addScriptTag({ url });
}, { timeout: 120_000 });

afterEach(async () => {
  assert.deepEqual(await sheet.finish(), [], 'the page reported errors');
}, HOOK);

// The page goes with its browser: closing one that hangs would wait without an end.
after(async () => { await harness?.close(); }, HOOK);

// ------------------------------------------------------------------ the lists of modules: what the shell is told

/** Records what a sheet hands the shell module (/shell/modules.ts). */
async function listenToShell() {
  await sheet.page.evaluate(`(async () => {
    window.__shell = [];
    const heard = {};
    for (const name of ['setDisabledModules', 'setHiddenModules', 'setModuleOrder', 'setMobileNavOrder']) heard[name] = (value) => { window.__shell.push([name, value]); };
    heard.refreshThirdPartyModules = async () => { window.__shell.push(['refreshThirdPartyModules']); };
    const { registerModules } = await import('/shell/modules.js');
    registerModules(new Proxy({ isModuleDisabled: () => false, ...heard }, { get: (impl, key) => impl[key] ?? (() => undefined) }));
  })()`);
}
/** What the shell was told since the last call. */
const shellHeard = () => /** @type {Promise<Array<[string, any]>>} */ (sheet.page.evaluate('window.__shell.splice(0)'));
/** Whether the focus stands on `selector`. @param {string} selector */
const focused = (selector) => sheet.page.evaluate((sel) => Boolean(document.activeElement?.matches(sel)), selector);
/** Waits until the focus stands on `selector`: a closing question hands it back on its own. @param {string} selector */
const focusComes = (selector) => sheet.until(`the focus goes to ${selector}`, (sel) => document.activeElement?.matches(sel), selector);

const EXTRA = { id: 'my-lamp', name: 'Lampen <b>an</b>', enabled: true, status: 'enabled', version: '1.2.0', description: 'Schaltet Licht', accent: '#336699', icon: 'lightbulb' };
const COMMIT = 'a'.repeat(40);
const BEFORE = 'b'.repeat(40);

// ------------------------------------------------------------------ navigation: my order, my modules, my three places

const NAVIGATION = '/settings/modules/navigation';
const hides = (/** @type {string} */ id) => `[data-module-hide="${id}"]`;
const rowOf = (/** @type {string} */ id) => `#module-toggles [data-module-row-id="${id}"]`;
const SLOTS = '[data-mobile-nav-slot]';

/** Opens the navigation sheet. @param {object} [preferences] @param {{ role?: string, extras?: object[] }} [who] */
async function openNavigation(preferences = {}, { role = 'admin', extras = [] } = {}) {
  sheet.answer('GET /modules', { data: extras });
  sheet.answer('GET /preferences', { data: { ...PREFERENCES, disabled_modules: [], hidden_modules: [], module_order: [], mobile_nav_order: [], ...preferences } });
  await sheet.open(NAVIGATION, { role });
  await listenToShell();
}
/** The ids of a group's rows in their order. @param {string} id one of the rows */
const groupOrder = (id) => sheet.page.$eval(rowOf(id), (row) => [...row.parentElement?.children ?? []].map((el) => /** @type {HTMLElement} */ (el).dataset.moduleRowId));
const slots = () => sheet.page.$$eval(SLOTS, (all) => all.map((el) => /** @type {HTMLSelectElement} */ (el).value));
/** The answer the server gives back is what was sent. */
const savesAll = () => hands.savesAs();
const allFree = () => sheet.until('nothing is being saved', () => !document.querySelector('#module-toggles [aria-busy], [data-mobile-nav-slot]:disabled:not(:has(option[value=""]))'));

/** Every icon of the rows is drawn. The shell does it for a sheet it opened, not for one that draws itself anew. */
async function iconsStand() {
  const icons = await sheet.page.$eval('#module-toggles', (list) => {
    const holders = [...list.querySelectorAll('.settings-module-row__handle, [data-kitchen-expand]')];
    return { holders: holders.length > 5, empty: holders.filter((el) => !el.querySelector('svg')).length, left: list.querySelectorAll('i[data-lucide]').length };
  });
  assert.deepEqual(icons, { holders: true, empty: 0, left: 0 });
}

test('the navigation in its groups: my modules with a switch, the fixed ones without, one that is off for all says so', async () => {
  await openNavigation({ disabled_modules: ['notes'], hidden_modules: ['contacts'] }, { extras: [EXTRA, { ...EXTRA, id: 'quiet', name: 'Leise', menu: { show: false } }, { ...EXTRA, id: 'broken', name: 'Kaputt', status: 'error', error: 'module.json fehlt', enabled: false }] });
  assert.deepEqual((await groupOrder('calendar')), ['calendar', 'tasks', 'rewards', 'notes', 'schedule']);
  await iconsStand();
  for (const id of ['dashboard', 'settings']) assert.equal(await sheet.see(hides(id)), null, `${id} always stands`);

  const state = async (/** @type {string} */ id) => {
    const [row, box] = [await sheet.see(rowOf(id)), await sheet.see(hides(id))];
    return [box?.checked, box?.disabled, row?.classes.includes('settings-module-row--hidden'), row?.classes.includes('settings-module-row--disabled')];
  };
  assert.deepEqual([await state('tasks'), await state('contacts'), await state('notes')], [[true, false, false, false], [false, false, true, false], [true, true, false, true]]);
  assert.deepEqual(await sheet.described(hides('notes')), [await sheet.t('settings.thirdPartyModulesStatusDisabled')], 'the lock names its reason');
  assert.equal(await sheet.page.$eval(hides('tasks'), (el) => el.getAttribute('aria-label') ?? /** @type {HTMLInputElement} */ (el).labels?.[0]?.textContent?.trim()),
    await sheet.t('settings.modulesInMyNavigation', { module: await sheet.t('nav.tasks') }));

  // Modules of the household's own: their name as text, their state only where it differs, no switch.
  const extra = async (/** @type {string} */ id) => sheet.page.$eval(rowOf(id), (row) => ({
    name: row.querySelector('.settings-module-row__name')?.textContent, status: row.querySelector('.settings-module-status')?.textContent ?? null,
    error: row.querySelector('[role="alert"]')?.textContent ?? null, handle: Boolean(row.querySelector('[data-module-handle]')), hide: Boolean(row.querySelector('[data-module-hide]')),
    accent: /** @type {HTMLElement} */ (row.querySelector('.settings-module-row__icon'))?.style.getPropertyValue('--module-row-accent').trim(),
  }));
  assert.deepEqual(await extra('third-party-my-lamp'), { name: EXTRA.name, status: null, error: null, handle: true, hide: false, accent: '#336699' });
  assert.deepEqual([(await extra('third-party-quiet')).status, (await extra('third-party-quiet')).handle], [await sheet.t('settings.modulesMenuDisabled'), false]);
  assert.deepEqual([(await extra('third-party-broken')).error, (await extra('third-party-broken')).status], ['module.json fehlt', await sheet.t('settings.thirdPartyModulesStatusError')]);
});

test('hiding a module saves mine alone, keeps the focus, and says which place below moved (#673)', async () => {
  await openNavigation({ hidden_modules: ['contacts'], mobile_nav_order: ['calendar', 'tasks', 'kitchen'] });
  savesAll();
  await sheet.page.focus(hides('health'));
  await sheet.click(hides('health'));
  const first = await hands.saved();
  assert.deepEqual([Object.keys(first).sort(), first.hidden_modules.toSorted()], [['hidden_modules', 'module_order'], ['contacts', 'health']]);
  await hands.told('settings.modulesSaved');
  await allFree();
  assert.deepEqual([await focused(hides('health')), (await sheet.see(rowOf('health')))?.classes.includes('settings-module-row--hidden')], [true, true]);
  assert.deepEqual((await shellHeard()).map(([name]) => name).toSorted(), ['setHiddenModules', 'setModuleOrder']);

  await sheet.click(hides('calendar'));
  const second = await hands.saved();
  assert.deepEqual(second.mobile_nav_order.slice(0, 2), ['tasks', 'kitchen']);
  assert.deepEqual(await slots(), second.mobile_nav_order, 'what the bar shows is what is saved');
  const place = await sheet.page.$eval('#mobile-nav-slot-1', (el) => /** @type {HTMLSelectElement} */ (el).selectedOptions[0].textContent?.trim());
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.modulesHiddenSavedSlot', { position: 1, module: place })]);
  await allFree();
  assert.equal(await sheet.page.$eval('#mobile-nav-slot-1', (el) => [...el.querySelectorAll('option')].some((option) => option.value === 'calendar')), false, 'a hidden module is no candidate');
  assert.ok((await shellHeard()).some(([name]) => name === 'setMobileNavOrder'));

  await sheet.click(hides('contacts'));
  assert.deepEqual((await hands.saved()).hidden_modules.toSorted(), ['calendar', 'health']);
  await hands.told('settings.modulesSaved');
  await allFree();
  assert.equal((await sheet.see(rowOf('contacts')))?.classes.includes('settings-module-row--hidden'), false);
});

test('the kitchen is one entry of four: the group takes its rooms along, four single ones are the group (#790)', async () => {
  const ROOMS = ['meals', 'recipes', 'shopping', 'pantry'];
  await openNavigation({ disabled_modules: ['pantry'] });
  const states = async () => Promise.all(['kitchen', ...ROOMS].map(async (id) => (await sheet.see(hides(id)))?.checked));
  const faded = (/** @type {string} */ id) => sheet.page.$eval(hides(id), (el) => el.closest('.settings-module-kitchen__child-row')?.classList.contains('settings-module-kitchen__child-row--hidden'));
  const TRIGGER = '[data-kitchen-expand]';
  const unfolded = async () => [(await sheet.see(TRIGGER))?.attrs['aria-expanded'], (await sheet.see('[data-kitchen-children]'))?.shown];
  assert.deepEqual([await unfolded(), (await sheet.see(TRIGGER))?.text], [['false', false], await sheet.t('settings.kitchenActiveCount', { count: 3 })]);
  await sheet.click(TRIGGER);
  assert.deepEqual(await unfolded(), ['true', true]);
  assert.equal((await sheet.see(hides('pantry')))?.disabled, true);

  // One room alone leaves the group, and its row, as they are.
  savesAll();
  await sheet.click(hides('meals'));
  assert.deepEqual((await hands.saved()).hidden_modules, ['meals']);
  await sheet.toast();
  await allFree();
  assert.deepEqual([(await states()).slice(0, 2), await faded('meals'), (await sheet.see(rowOf('kitchen')))?.classes.includes('settings-module-row--hidden')], [[true, false], true, false]);

  await sheet.click(hides('kitchen'));
  assert.deepEqual((await hands.saved()).hidden_modules.toSorted(), ['meals', 'recipes', 'shopping'], 'the one that is off for all is not hidden by the way');
  await sheet.toast();
  await allFree();
  assert.deepEqual([await states(), await faded('meals')], [[false, false, false, false, true], true]);

  await sheet.click(hides('meals'));
  assert.deepEqual((await hands.saved()).hidden_modules.toSorted(), ['recipes', 'shopping']);
  await sheet.toast();
  await allFree();
  assert.deepEqual([await states(), await faded('meals'), (await sheet.see(rowOf('kitchen')))?.classes.includes('settings-module-row--hidden')], [[true, true, false, false, true], false, false]);
  await sheet.click(hides('meals'));
  await hands.saved();
  await allFree();
  assert.deepEqual([await states(), (await sheet.see(rowOf('kitchen')))?.classes.includes('settings-module-row--hidden')], [[false, false, false, false, true], true]);
});

test('a hiding that fails draws the sheet as it is stored', async () => {
  await openNavigation({ hidden_modules: ['contacts'] });
  hands.refuses();
  await sheet.click(hides('health'));
  await hands.saved();
  await hands.failedToast();
  await sheet.until('the switch is back', (sel) => /** @type {HTMLInputElement} */ (document.querySelector(sel))?.checked, hides('health'));
  assert.deepEqual([(await sheet.see(hides('contacts')))?.checked, await shellHeard()], [false, []]);
  await iconsStand();
});

test('a row moves by the arrow keys and by its menu, keeps the focus and tells its new place (#2180)', async () => {
  await openNavigation({ module_order: ['tasks', 'calendar', 'rewards', 'notes', 'schedule'] });
  const START = ['tasks', 'calendar', 'rewards', 'notes', 'schedule'];
  const handle = (/** @type {string} */ id) => `${rowOf(id)} [data-module-handle]`;
  const label = async (/** @type {string} */ id, /** @type {number} */ index) => `${await sheet.t('shopping.reorderHandle', { name: await sheet.t(`nav.${id}`) })}, ${await sheet.t('shopping.reorderPosition', { index, total: 5 })}`;
  const item = (/** @type {string} */ id, /** @type {string} */ way) => `${rowOf(id)} [data-action="module-move-${way}"]`;
  assert.deepEqual([await groupOrder('tasks'), (await sheet.see(handle('calendar')))?.attrs['aria-label']], [START, await label('calendar', 2)]);
  assert.deepEqual([(await sheet.see(item('tasks', 'up')))?.disabled, (await sheet.see(item('tasks', 'down')))?.disabled, (await sheet.see(item('schedule', 'down')))?.disabled], [true, false, true]);

  savesAll();
  await sheet.page.focus(handle('calendar'));
  await sheet.page.keyboard.press('ArrowUp');
  const body = await hands.saved();
  assert.deepEqual(body.module_order.filter((/** @type {string} */ id) => START.includes(id)), ['calendar', 'tasks', 'rewards', 'notes', 'schedule']);
  await hands.told('settings.modulesOrderSaved');
  assert.deepEqual([await groupOrder('tasks'), await focused(handle('calendar')), (await sheet.see(handle('calendar')))?.attrs['aria-label']], [['calendar', 'tasks', 'rewards', 'notes', 'schedule'], true, await label('calendar', 1)]);
  assert.deepEqual([(await sheet.see(item('calendar', 'up')))?.disabled, (await sheet.see(item('tasks', 'up')))?.disabled], [true, false]);
  await sheet.page.keyboard.press('ArrowUp');
  assert.deepEqual(sheet.takeWrites(), [], 'there is no place above the first');

  await sheet.click(item('notes', 'down'));
  await hands.saved();
  await hands.told('settings.modulesOrderSaved');
  assert.deepEqual([await groupOrder('tasks'), await focused(`${rowOf('notes')} .row-action--more`)], [['calendar', 'tasks', 'rewards', 'schedule', 'notes'], true]);

  hands.refuses();
  await sheet.page.focus(handle('rewards'));
  await sheet.page.keyboard.press('ArrowDown');
  await hands.saved();
  await hands.failedToast();
  assert.deepEqual([await groupOrder('tasks'), (await sheet.see(handle('rewards')))?.attrs['aria-label'], await focused(handle('rewards'))], [['calendar', 'tasks', 'rewards', 'schedule', 'notes'], await label('rewards', 3), true]);
});

test('while one change is being saved, a hiding waits its turn and a move is not taken (#790)', async () => {
  await openNavigation({ module_order: ['calendar', 'tasks', 'rewards', 'notes', 'schedule'] });
  savesAll();
  await sheet.hold('/preferences');
  await sheet.page.focus(`${rowOf('tasks')} [data-module-handle]`);
  await sheet.page.keyboard.press('ArrowDown');
  await sheet.until('the order is on its way', () => /** @type {any} */ (window).__settingsHeld() === 1);
  await sheet.page.keyboard.press('ArrowDown');
  assert.deepEqual((await groupOrder('tasks')).slice(0, 3), ['calendar', 'rewards', 'tasks'], 'the second step is not taken');
  await sheet.click(hides('health'));
  assert.equal(await sheet.heldCount(), 1);
  const busy = () => sheet.page.$$eval('#module-toggles [aria-busy="true"]', (all) => all.map((el) => /** @type {HTMLElement} */ (el).dataset.moduleHide));
  assert.deepEqual(await busy(), ['health'], 'a screen reader hears which one is being saved');
  await sheet.release();
  const [order, both] = await sheet.writes(2);
  assert.deepEqual([order.body.hidden_modules, both.body.hidden_modules], [[], ['health']]);
  assert.deepEqual(both.body.module_order, order.body.module_order);
  await sheet.until('nothing is busy any more', () => !document.querySelector('#module-toggles [aria-busy]'));
});

test('a place that moves while the order is being saved is stored with the hiding that moved it (#790)', async () => {
  await openNavigation({ mobile_nav_order: ['calendar', 'tasks', 'kitchen'] });
  savesAll();
  await sheet.hold('/preferences');
  await sheet.page.focus(`${rowOf('tasks')} [data-module-handle]`);
  await sheet.page.keyboard.press('ArrowDown');
  await sheet.until('the order is on its way', () => /** @type {any} */ (window).__settingsHeld() === 1);
  await sheet.click(hides('calendar'));
  await sheet.release();
  const [, hiding] = await sheet.writes(2);
  assert.deepEqual([hiding.body.hidden_modules, hiding.body.mobile_nav_order], [['calendar'], await slots()], 'what the bar shows is what is saved');
});

// #3860: a custom module parked on a place, switched off (or its list just failed to load) at the
// moment the sheet opens, is resolved away for the bar - a stand-in sits in the bar instead, in a
// place of its own, not necessarily its old one. Choosing a DIFFERENT place must not bake the
// stand-in in as the real favourite and lose the custom module's place for good.
test('a place filled in for an unavailable custom favourite is not overwritten by choosing a different place (#3860)', async () => {
  await openNavigation({ mobile_nav_order: ['third-party-lamp', 'tasks', 'kitchen'] });
  assert.deepEqual(await slots(), ['tasks', 'kitchen', 'calendar'], 'the custom favourite is unavailable, a default fills in for it');
  savesAll();
  await sheet.choose('#mobile-nav-slot-2', 'birthdays');
  assert.deepEqual(await hands.saved(), { mobile_nav_order: ['third-party-lamp', 'tasks', 'birthdays'] },
    'the untouched custom favourite is still there, not the default that stood in for it');
  await hands.told('settings.mobileNavigationSaved');
});

test('choosing the place a default filled in puts the choice there and moves no other place (#3860)', async () => {
  await openNavigation({ mobile_nav_order: ['third-party-lamp', 'tasks', 'kitchen'] });
  savesAll();
  await sheet.choose('#mobile-nav-slot-3', 'birthdays');
  assert.deepEqual(await hands.saved(), { mobile_nav_order: ['tasks', 'kitchen', 'birthdays'] },
    'three visible places are taken now, so the favourite the default stood in for gives way');
  await hands.told('settings.mobileNavigationSaved');
});

/** The next save waits for `refuse()` and is turned down then; every save after it goes to the server. */
async function refusesNext() {
  await sheet.page.evaluate(() => {
    const win = /** @type {any} */ (window);
    const real = window.fetch;
    window.fetch = (input, init) => {
      if ((init?.method ?? 'GET') !== 'PUT') return real(input, init);
      window.fetch = real;
      return new Promise((resolve) => {
        win.__refuse = () => resolve(new Response(JSON.stringify({ error: 'SERVER TEXT', code: 500 }), { status: 500, headers: { 'Content-Type': 'application/json' } }));
      });
    };
    win.__refuse = null;
  });
  const underWay = () => sheet.until('the save is on its way', () => /** @type {any} */ (window).__refuse);
  return { underWay, refuse: () => sheet.page.evaluate('window.__refuse()') };
}

test('a place chosen while a hiding is being saved is what the sheet shows and stores when the hiding fails', async () => {
  await openNavigation({ mobile_nav_order: ['calendar', 'tasks', 'kitchen'] });
  savesAll();
  const next = await refusesNext();
  await sheet.click(hides('calendar'));
  await next.underWay();
  await sheet.choose('#mobile-nav-slot-1', 'health');
  await next.refuse();
  assert.deepEqual(await hands.saved(), { mobile_nav_order: ['health', 'tasks', 'kitchen'] });
  await hands.usable('#mobile-nav-slot-1');
  await allFree();
  assert.deepEqual([await slots(), (await sheet.see(hides('calendar')))?.checked], [['health', 'tasks', 'kitchen'], true]);
});

test('a hiding that fails shows the places that are stored, not a choice that failed before', async () => {
  await openNavigation({ mobile_nav_order: ['calendar', 'tasks', 'kitchen'] });
  savesAll();
  await sheet.choose('#mobile-nav-slot-2', 'birthdays');
  await hands.saved();
  await hands.told('settings.mobileNavigationSaved');
  await hands.usable('#mobile-nav-slot-1');
  hands.refuses();
  await sheet.choose('#mobile-nav-slot-1', 'health');
  await hands.saved();
  await hands.failedToast();
  await hands.usable('#mobile-nav-slot-1');
  for (const id of ['notes', 'kitchen']) {
    await sheet.click(hides(id));
    await hands.saved();
    await hands.failedToast();
    await allFree();
    assert.deepEqual([await slots(), (await sheet.see(hides(id)))?.checked, (await sheet.see(hides('meals')))?.checked], [['calendar', 'birthdays', 'kitchen'], true, true], id);
  }
});

test('a module that is hidden while its place still waits does not come back into the bar', async () => {
  await openNavigation({ mobile_nav_order: ['calendar', 'tasks', 'kitchen'] });
  savesAll();
  await sheet.hold('/preferences');
  await sheet.page.focus(`${rowOf('tasks')} [data-module-handle]`);
  await sheet.page.keyboard.press('ArrowDown');
  await sheet.until('the order is on its way', () => /** @type {any} */ (window).__settingsHeld() === 1);
  await sheet.choose('#mobile-nav-slot-1', 'health');
  await sheet.click(hides('health'));
  await sheet.release();
  const [, place, hiding] = await sheet.writes(3);
  await allFree();
  assert.deepEqual([place.body.mobile_nav_order.includes('health'), hiding.body.hidden_modules, hiding.body.mobile_nav_order, (await slots()).includes('health')],
    [false, ['health'], await slots(), false]);
});

test('a module hidden while a place waits does not move the place that was chosen (#3860)', async () => {
  await openNavigation({ mobile_nav_order: ['calendar', 'tasks', 'kitchen'] });
  savesAll();
  await sheet.hold('/preferences');
  await sheet.page.focus(`${rowOf('tasks')} [data-module-handle]`);
  await sheet.page.keyboard.press('ArrowDown');
  await sheet.until('the order is on its way', () => /** @type {any} */ (window).__settingsHeld() === 1);
  await sheet.choose('#mobile-nav-slot-2', 'birthdays');
  await sheet.click(hides('calendar'));
  const shown = await slots();
  await sheet.release();
  const [, place, hiding] = await sheet.writes(3);
  await allFree();
  assert.deepEqual([shown[0], place.body.mobile_nav_order, hiding.body.mobile_nav_order, await slots()], ['birthdays', shown, shown, shown]);
});

test('a place chosen after sorting is stored where it was chosen, also in a bar of defaults (#3860)', async () => {
  await openNavigation({ mobile_nav_order: [], hidden_modules: ['calendar', 'tasks'] });
  savesAll();
  const before = await slots();
  assert.deepEqual(before, ['kitchen', 'rewards', 'notes'], 'defaults fill the bar');
  await sheet.page.focus(`${rowOf('schedule')} [data-module-handle]`);
  // Above rewards: the defaults worked out anew would put it on the second place.
  for (let step = 0; step < 2; step += 1) {
    await sheet.page.keyboard.press('ArrowUp');
    await hands.saved();
    await hands.told('settings.modulesOrderSaved');
  }
  await sheet.choose('#mobile-nav-slot-3', 'schedule');
  const expected = [before[0], before[1], 'schedule'];
  assert.deepEqual(await hands.saved(), { mobile_nav_order: expected });
  await hands.told('settings.mobileNavigationSaved');
  assert.deepEqual(await slots(), expected);
});

test('a hiding that waited for a move is saved with the stored order when the move fails', async () => {
  const START = ['calendar', 'tasks', 'rewards', 'notes', 'schedule'];
  await openNavigation({ module_order: START });
  savesAll();
  const next = await refusesNext();
  await sheet.page.focus(`${rowOf('tasks')} [data-module-handle]`);
  await sheet.page.keyboard.press('ArrowDown');
  await next.underWay();
  await sheet.click(hides('health'));
  await next.refuse();
  const body = await hands.saved();
  assert.deepEqual([body.hidden_modules, body.module_order.filter((/** @type {string} */ id) => START.includes(id))], [['health'], START]);
  await allFree();
  assert.deepEqual([await groupOrder('tasks'), (await sheet.see(hides('health')))?.checked], [START, false]);
});

/** Drags a row by its handle over another one. @param {string} from @param {string} to */
async function drag(from, to) {
  const { page } = sheet;
  await sheet.until('the rows can be dragged', (sel) => Object.keys(document.querySelector(sel)?.parentElement ?? {}).some((key) => key.startsWith('Sortable')), rowOf(from));
  const [start, end] = await page.evaluate((a, b) => {
    document.querySelector(a)?.scrollIntoView({ block: 'center', behavior: 'instant' });
    return [`${a} [data-module-handle]`, b].map((sel) => {
      const { x, y, width, height } = /** @type {Element} */ (document.querySelector(sel)).getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2, height };
    });
  }, rowOf(from), rowOf(to));
  const goal = end.y + (end.y > start.y ? 1 : -1) * end.height * 0.3;
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let i = 1; i <= 15; i += 1) {
    await page.mouse.move(start.x, start.y + ((goal - start.y) * i) / 15);
    await new Promise((resolve) => { setTimeout(resolve, 30); });
  }
  await new Promise((resolve) => { setTimeout(resolve, 250); });
  await page.mouse.up();
}

test('a dragged row is saved where it was dropped, twice in a row; while a save runs a drag is not taken', async () => {
  await openNavigation({ module_order: ['calendar', 'tasks', 'rewards', 'notes', 'schedule'] });
  const inGroup = (/** @type {any} */ body) => body.module_order.filter((/** @type {string} */ id) => ['calendar', 'tasks', 'rewards', 'notes', 'schedule'].includes(id));
  savesAll();
  await drag('calendar', 'rewards');
  const first = ['tasks', 'rewards', 'calendar', 'notes', 'schedule'];
  assert.deepEqual([inGroup(await hands.saved()), await groupOrder('tasks')], [first, first]);
  await hands.told('settings.modulesOrderSaved');
  await drag('schedule', 'rewards');
  const second = ['tasks', 'schedule', 'rewards', 'calendar', 'notes'];
  assert.deepEqual([inGroup(await hands.saved()), await groupOrder('tasks')], [second, second]);
  await hands.told('settings.modulesOrderSaved');

  await sheet.hold('/preferences');
  await sheet.click(hides('health'));
  await sheet.until('the hiding is on its way', () => /** @type {any} */ (window).__settingsHeld() === 1);
  await drag('tasks', 'rewards');
  assert.deepEqual([await groupOrder('tasks'), await sheet.heldCount()], [second, 1]);
  await sheet.release();
  assert.deepEqual(inGroup(await hands.saved()), second);
  await hands.told('settings.modulesSaved');
  await hands.quiet();
  assert.deepEqual(sheet.takeWrites(), []);
});

test('my three places below: each module once, a change saves all three, a failure keeps them usable', async () => {
  await openNavigation({ mobile_nav_order: ['notes', 'tasks', 'calendar'], hidden_modules: ['contacts'] });
  assert.deepEqual(await slots(), ['notes', 'tasks', 'calendar']);
  const offers = await sheet.page.$eval('#mobile-nav-slot-1', (el) => [...el.querySelectorAll('option')].map((option) => [option.value, option.disabled]));
  const known = Object.fromEntries(offers);
  assert.deepEqual([known.notes, known.tasks, known.calendar, known.health, known.contacts, known.dashboard], [false, true, true, false, undefined, undefined]);
  assert.equal(await hands.named('#mobile-nav-slot-2'), await sheet.t('settings.mobileNavigationSlotLabel', { position: 2 }));

  hands.refuses();
  await sheet.choose('#mobile-nav-slot-1', 'health');
  assert.deepEqual(await hands.saved(), { mobile_nav_order: ['health', 'tasks', 'calendar'] });
  await hands.failedToast();
  await hands.usable('#mobile-nav-slot-1');
  assert.deepEqual(await shellHeard(), []);

  sheet.answer('PUT /preferences', { data: { mobile_nav_order: ['health', 'tasks', 'calendar'] } });
  sheet.answer('GET /preferences', { data: { ...PREFERENCES, mobile_nav_order: ['health', 'tasks', 'calendar'] } });
  const locked = () => sheet.page.$$eval(SLOTS, (all) => all.map((el) => /** @type {HTMLSelectElement} */ (el).disabled));
  assert.deepEqual(await locked(), [false, false, false]);
  await sheet.hold('/preferences');
  await sheet.choose('#mobile-nav-slot-1', 'health');
  await sheet.until('the place is on its way', () => /** @type {any} */ (window).__settingsHeld() === 1);
  assert.deepEqual(await locked(), [true, true, true], 'one choice at a time');
  await sheet.release();
  await hands.saved();
  await hands.told('settings.mobileNavigationSaved');
  assert.deepEqual(await shellHeard(), [['setMobileNavOrder', ['health', 'tasks', 'calendar']]]);
  await hands.usable('#mobile-nav-slot-1');

  // Fewer than three candidates: a place without one says so and offers nothing.
  // 'shopping' is hidden too, alongside the rest of the kitchen group's rooms: its own
  // mobile-nav candidate (#2919) would otherwise stand next to 'kitchen' as a second one.
  await openNavigation({ hidden_modules: ['calendar', 'tasks', 'rewards', 'notes', 'schedule', 'contacts', 'birthdays', 'budget', 'documents', 'inventory', 'housekeeping', 'waste', 'health', 'shopping'] });
  const empty = await sheet.see('#mobile-nav-slot-2');
  assert.deepEqual([await slots(), empty?.disabled, empty?.option], [['kitchen', '', ''], true, await sheet.t('settings.mobileNavigationEmptyOption')]);
});

test('a member finds the enabled third-party modules in the list and in the three places (#3781)', async () => {
  const lamp = 'third-party-my-lamp';
  await openNavigation({ module_order: ['tasks', 'calendar'] }, { role: 'member', extras: [EXTRA, { ...EXTRA, id: 'quiet', name: 'Leise', menu: { show: false } }] });
  assert.ok(await sheet.see(rowOf(lamp)), 'the module has a row');
  const offers = await sheet.page.$eval('#mobile-nav-slot-1', (el) => [...el.querySelectorAll('option')].map((option) => option.value));
  assert.deepEqual([offers.includes(lamp), offers.includes('third-party-quiet')], [true, false]);

  sheet.answer('PUT /preferences', { data: {} });
  sheet.takeRequests();
  await sheet.choose('#mobile-nav-slot-1', lamp);
  assert.equal((await hands.saved()).mobile_nav_order[0], lamp);
  await allFree();
  assert.equal((await slots())[0], lamp);
});

test('hiding a module leaves a switched-off third-party module at its place in my order (#3781)', async () => {
  const [a, b, c] = ['a', 'b', 'c'].map((id) => `third-party-${id}`);
  await openNavigation({ module_order: ['tasks', a, b, c] }, { role: 'member', extras: [{ ...EXTRA, id: 'a', name: 'A' }, { ...EXTRA, id: 'c', name: 'C' }] });
  savesAll();
  await sheet.click(hides('health'));
  assert.deepEqual((await hands.saved()).module_order.filter((/** @type {string} */ id) => id.startsWith('third-party-')), [a, b, c]);
});

test('a member sorts what they see, and what the sheet cannot show them stays in their order (#790)', async () => {
  await openNavigation({ module_order: ['third-party-my-lamp', 'tasks', 'calendar'] }, { role: 'member' });
  assert.deepEqual(sheet.takeRequests().map(({ path }) => path).filter((path) => path.startsWith('/modules')), ['/modules'], 'the list for admins is not asked for');
  savesAll();
  await sheet.click(hides('health'));
  assert.ok((await hands.saved()).module_order.includes('third-party-my-lamp'));
});

test('without my settings the navigation shows no rows, only a retry (#790)', async () => {
  sheet.answer('GET /modules', { data: [] });
  sheet.answer('GET /preferences', refusal(), 500);
  await sheet.open(NAVIGATION, { role: 'admin' });
  assert.deepEqual([await sheet.see(SLOTS), await sheet.see('#module-toggles')], [null, null]);
  const alert = await sheet.see('.settings-leaf [role="alert"]');
  assert.ok(alert?.shown && !alert.text.includes('SERVER TEXT'));
  sheet.answer('GET /preferences', { data: PREFERENCES });
  await sheet.click('.settings-leaf [role="alert"] button, .settings-retry-state button');
  await sheet.until('the rows came', () => document.querySelector('#module-toggles'));
  await iconsStand();
});

// ------------------------------------------------------------------ active: what the household has

const ACTIVE = '/settings/modules/active';
const INFO = 'GET /modules/install/info';
const FROM_GITHUB = { source: 'github', url: 'https://github.com/someone/lamps', ref: 'main', commit: COMMIT, previousCommit: BEFORE, installedAt: '2026-10-19T08:00:00Z', installedByName: 'Alex & Co' };
const switchOf = (/** @type {string} */ id) => `:is([data-built-in-module-toggle="${id}"], [data-kitchen-child-toggle="${id}"], [data-third-party-module-toggle="${id}"])`;

/** Opens the sheet of the active modules. @param {object} [preferences] @param {object[]} [extras] @param {object} [info] */
async function openActive(preferences = {}, extras = [], info = { webInstall: true, writable: true, persistent: true }) {
  sheet.answer('GET /modules', { data: extras });
  sheet.answer(INFO, { data: info });
  await hands.open(ACTIVE, preferences);
  await listenToShell();
}
const drawnAnew = (/** @type {string} */ id, /** @type {boolean} */ on) => sheet.until('the sheet is drawn anew', (sel, want) => {
  const box = /** @type {HTMLInputElement | null} */ (document.querySelector(sel));
  return box && !box.disabled && box.checked === want && !box.closest('[data-stale]');
}, switchOf(id), on);

test('switching a module off for the household sends all that are off, tells the shell and says it; a failure goes back', async () => {
  await openActive({ disabled_modules: ['notes', 'pantry'] });
  assert.deepEqual([(await sheet.see(switchOf('notes')))?.checked, (await sheet.see(switchOf('tasks')))?.checked, await sheet.see(switchOf('dashboard'))], [false, true, null]);
  assert.equal(await sheet.page.$eval(switchOf('tasks'), (el) => el.getAttribute('aria-label') ?? /** @type {HTMLInputElement} */ (el).labels?.[0]?.textContent?.trim()),
    await sheet.t('settings.modulesEnableForHousehold', { module: await sheet.t('nav.tasks') }));
  const chip = (/** @type {string} */ id) => sheet.page.$eval(rowOf(id), (row) => row.querySelector('.settings-module-status')?.textContent ?? null);
  assert.deepEqual([await chip('notes'), await chip('tasks')], [await sheet.t('settings.thirdPartyModulesStatusDisabled'), null], 'a word only where the state differs');

  hands.refuses();
  await sheet.click(switchOf('tasks'));
  assert.deepEqual((await hands.saved()).disabled_modules.toSorted(), ['notes', 'pantry', 'tasks']);
  await hands.failedToast();
  await hands.usable(switchOf('tasks'));
  assert.deepEqual([(await sheet.see(switchOf('tasks')))?.checked, await shellHeard()], [true, []]);
  await sheet.click(switchOf('health'));
  assert.deepEqual((await hands.saved()).disabled_modules.toSorted(), ['health', 'notes', 'pantry'], 'the one that failed does not go off with the next');
  await hands.failedToast();
  await hands.usable(switchOf('health'));

  sheet.answer('PUT /preferences', { data: { disabled_modules: ['notes', 'pantry', 'tasks'] } });
  sheet.answer('GET /preferences', { data: { ...PREFERENCES, disabled_modules: ['notes', 'pantry', 'tasks'] } });
  await sheet.click(switchOf('tasks'));
  await hands.saved();
  await hands.told('settings.thirdPartyModulesSaved');
  assert.deepEqual(await shellHeard(), [['setDisabledModules', ['notes', 'pantry', 'tasks']]]);
  await drawnAnew('tasks', false);
  assert.equal(await chip('tasks'), await sheet.t('settings.thirdPartyModulesStatusDisabled'));
});

test('the kitchen has no switch of its own, its four rooms do', async () => {
  await openActive({ disabled_modules: ['pantry'] });
  assert.equal(await sheet.see(`${rowOf('kitchen')} [data-built-in-module-toggle]`), null);
  const TRIGGER = '[data-kitchen-expand]';
  assert.deepEqual([(await sheet.see(TRIGGER))?.text, (await sheet.see('[data-kitchen-children]'))?.shown], [await sheet.t('settings.kitchenActiveCount', { count: 3 }), false]);
  await sheet.click(TRIGGER);
  assert.deepEqual([(await sheet.see(TRIGGER))?.attrs['aria-expanded'], (await sheet.see('[data-kitchen-children]'))?.shown], ['true', true]);
  hands.savesAs();
  await sheet.click(switchOf('pantry'));
  assert.deepEqual(await hands.saved(), { disabled_modules: [] });
  await hands.told('settings.thirdPartyModulesSaved');
});

test('a switch leaves the sheet standing: same nodes, scroll, focus, open rooms; the server\'s list shows on the others (#3967)', async () => {
  await openActive({ disabled_modules: [] });
  await sheet.click('[data-kitchen-expand]');
  await sheet.page.evaluate((sel) => {
    const box = /** @type {HTMLInputElement} */ (document.querySelector(sel));
    // The harness has no app shell: the sheet's parent stands in for its scroller.
    const scroller = /** @type {HTMLElement} */ (document.querySelector('.settings-leaf')?.parentElement);
    scroller.style.cssText = 'height: 300px; overflow: auto';
    box.scrollIntoView({ block: 'center' });
    box.focus({ preventScroll: true });
    Object.assign(window, { __kept: { box, scroll: scroller.scrollTop, scroller } });
  }, switchOf('health'));
  sheet.takeRequests();
  // Another device switched the pantry and the notes off meanwhile.
  sheet.answer('PUT /preferences', { data: { disabled_modules: ['health', 'notes', 'pantry'] } });
  await sheet.page.keyboard.press('Space');
  await hands.told('settings.thirdPartyModulesSaved');
  await hands.usable(switchOf('health'));
  assert.deepEqual(await sheet.page.evaluate(() => {
    const { box, scroll, scroller } = /** @type {any} */ (window).__kept;
    return { sameSwitch: box.isConnected, focused: document.activeElement === box, scrolled: scroll > 0, scrollKept: scroller.scrollTop === scroll };
  }), { sameSwitch: true, focused: true, scrolled: true, scrollKept: true });
  assert.deepEqual([(await sheet.see('[data-kitchen-children]'))?.shown, (await sheet.see('[data-kitchen-expand]'))?.text],
    [true, await sheet.t('settings.kitchenActiveCount', { count: 3 })]);
  assert.deepEqual([(await sheet.see(switchOf('notes')))?.checked, (await sheet.see(switchOf('pantry')))?.checked], [false, false]);
  for (const id of ['health', 'notes']) {
    assert.equal(await sheet.page.$eval(rowOf(id), (row) => `${row.className.includes('--disabled')} ${row.querySelector('.settings-module-status')?.textContent}`),
      `true ${await sheet.t('settings.thirdPartyModulesStatusDisabled')}`);
  }
  assert.deepEqual(sheet.takeRequests().filter(({ method }) => method === 'GET'), [], 'nothing is loaded again');

  hands.refuses();
  await sheet.page.focus(switchOf('tasks'));
  await sheet.page.keyboard.press('Space');
  await hands.failedToast();
  await hands.usable(switchOf('tasks'));
  assert.deepEqual(await sheet.page.$eval(switchOf('tasks'), (el) => [/** @type {HTMLInputElement} */ (el).checked, document.activeElement === el]), [true, true], 'a refused switch goes back and keeps the focus');
});

test('a module of our own is switched at the server first; a refusal says its reason in the words of the app (#1671)', async () => {
  await openActive({}, [{ ...EXTRA, enabled: false, status: 'disabled' }]);
  sheet.answer('PATCH /modules/my-lamp', refusal('busy', 409), 409);
  await sheet.click(switchOf('my-lamp'));
  assert.deepEqual((await sheet.writes()).map(({ method, path, body }) => [method, path, body]), [['PATCH', '/modules/my-lamp', { enabled: true }]]);
  assert.deepEqual(await sheet.toast(), ['danger', await sheet.t('settings.installModuleErrorBusy')]);
  await hands.usable(switchOf('my-lamp'));
  assert.equal((await sheet.see(switchOf('my-lamp')))?.checked, false);

  sheet.answer('PATCH /modules/my-lamp', refusal(), 500);
  await sheet.click(switchOf('my-lamp'));
  await hands.failedToast();
  await hands.usable(switchOf('my-lamp'));

  sheet.takeRequests();
  sheet.answer('PATCH /modules/my-lamp', { data: {} });
  sheet.answer('GET /modules', { data: [EXTRA] });
  hands.savesAs();
  await sheet.click(switchOf('my-lamp'));
  assert.deepEqual((await sheet.writes(2)).map(({ method, path }) => `${method} ${path}`), ['PATCH /modules/my-lamp', 'PUT /preferences']);
  await hands.told('settings.thirdPartyModulesSaved');
  assert.deepEqual((await shellHeard()).map(([name]) => name), ['refreshThirdPartyModules', 'setDisabledModules']);
  await drawnAnew('my-lamp', true);
});

test('the details of a module name where it comes from, link its commit and the changes, and copy the full commit (#2064, #3309)', async () => {
  await openActive({}, [{ ...EXTRA, install: FROM_GITHUB }, { ...EXTRA, id: 'by-hand', name: 'Von Hand', version: undefined, description: undefined, install: null }, { ...EXTRA, id: 'from-zip', name: 'Zip', install: { source: 'zip', installedAt: 'unlesbar', installedByName: null } }]);
  const details = (/** @type {string} */ id) => sheet.page.$eval(`${rowOf(id)} .settings-module-row__details`, (el) => Object.fromEntries([...el.querySelectorAll('.settings-info-label')].map((label) => [label.textContent?.trim(), label.nextElementSibling?.textContent?.replace(/\s+/g, ' ').trim()])));
  const key = (/** @type {string} */ name) => sheet.t(`settings.moduleDetail${name}`);
  const lamp = await details('my-lamp');
  assert.deepEqual([lamp[await key('Id')], lamp[await key('Version')], lamp[await key('Description')], lamp[await key('InstalledBy')], lamp[await key('Folder')]], ['my-lamp', '1.2.0', 'Schaltet Licht', 'Alex & Co', 'modules/my-lamp']);
  assert.equal(lamp[await key('Source')], await sheet.t('settings.moduleSourceGithub', { url: 'https://github.com/someone/lamps @ main' }));
  assert.notEqual(lamp[await key('InstalledAt')], await key('Unknown'));
  const links = await sheet.page.$$eval(`${rowOf('my-lamp')} .settings-module-row__details a`, (all) => all.map((el) => [/** @type {HTMLAnchorElement} */ (el).href, /** @type {HTMLAnchorElement} */ (el).target, /** @type {HTMLAnchorElement} */ (el).rel]));
  assert.deepEqual(links, [[`${FROM_GITHUB.url}/commit/${COMMIT}`, '_blank', 'noopener noreferrer'], [`${FROM_GITHUB.url}/compare/${BEFORE}..${COMMIT}`, '_blank', 'noopener noreferrer']]);

  const hand = await details('by-hand');
  assert.deepEqual([hand[await key('Version')], hand[await key('Source')], hand[await key('InstalledAt')], hand[await key('Commit')], hand[await key('Description')]], [await key('Unknown'), await sheet.t('settings.moduleSourceManual'), undefined, undefined, undefined]);
  const zip = await details('from-zip');
  assert.deepEqual([zip[await key('Source')], zip[await key('InstalledAt')], zip[await key('InstalledBy')]], [await sheet.t('settings.moduleSourceZip'), await key('Unknown'), await key('FormerMember')]);

  const TOGGLE = `${rowOf('my-lamp')} .settings-module-row__details .settings-disclosure__trigger`;
  const COPY = `${rowOf('my-lamp')} .settings-module-commit button`;
  assert.equal((await sheet.see(COPY))?.shown, false);
  await sheet.click(TOGGLE);
  assert.deepEqual([(await sheet.see(COPY))?.shown, (await sheet.see(TOGGLE))?.attrs['aria-expanded']], [true, 'true']);
  await sheet.page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (/** @type {string} */ text) => { /** @type {any} */ (window).__copied = text; } } });
  });
  await sheet.click(COPY);
  await hands.told('settings.moduleCommitCopied');
  assert.equal(await sheet.page.evaluate('window.__copied'), COMMIT);

  // Without a clipboard the full commit stands beside the link, marked.
  await sheet.page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    document.execCommand = () => false;
  });
  await sheet.click(COPY);
  assert.deepEqual(await sheet.toast(), ['danger', await sheet.t('settings.moduleCommitCopyFailed')]);
  assert.equal((await sheet.see(`${rowOf('my-lamp')} .settings-module-commit input`))?.value, COMMIT);
  await sheet.page.evaluate(() => { Reflect.deleteProperty(navigator, 'clipboard'); Reflect.deleteProperty(document, 'execCommand'); });
});

const deletes = (/** @type {string} */ id) => `[data-module-delete="${id}"]`;
const moreOf = (/** @type {string} */ id) => `[popovertarget="module-menu-${id}"]`;

test('only what was installed here can be deleted; it asks first, and the focus goes to the neighbour (#1671)', async () => {
  const own = { ...EXTRA, install: FROM_GITHUB };
  const other = { ...own, id: 'second-one', name: 'Zweites' };
  const byHand = { ...EXTRA, id: 'by-hand', name: 'Von Hand', install: null };
  await openActive({}, [own], { webInstall: false, writable: true });
  assert.equal(await sheet.see(deletes('my-lamp')), null, 'the server would refuse it');

  await openActive({}, [own, other, byHand]);
  assert.deepEqual([Boolean(await sheet.see(deletes('my-lamp'))), await sheet.see(deletes('by-hand'))], [true, null]);
  await sheet.click(deletes('my-lamp'));
  const question = await hands.answered(false);
  assert.ok(question.includes(await sheet.t('settings.moduleDeleteConfirm', { name: EXTRA.name })), question);
  assert.ok(question.includes(await sheet.t('settings.moduleDeleteDetail', { id: 'my-lamp' })), question);
  assert.deepEqual(sheet.takeWrites(), []);

  sheet.answer('DELETE /modules/my-lamp', refusal('not_web_installed', 409), 409);
  await sheet.click(deletes('my-lamp'));
  await hands.answered(true);
  await sheet.writes();
  await hands.failedToast();
  assert.ok(await sheet.see(rowOf('my-lamp')));

  sheet.answer('DELETE /modules/my-lamp', { data: {} });
  sheet.answer('GET /modules', { data: [other, byHand] });
  await sheet.click(deletes('my-lamp'));
  await hands.answered(true);
  assert.deepEqual((await sheet.writes()).map(({ method, path }) => `${method} ${path}`), ['DELETE /modules/my-lamp']);
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.moduleDeleted', { name: EXTRA.name })]);
  await focusComes(moreOf('second-one'));
  assert.deepEqual([await sheet.see(rowOf('my-lamp')), (await shellHeard()).map(([name]) => name)], [null, ['refreshThirdPartyModules']]);

  sheet.answer('DELETE /modules/second-one', { data: {} });
  sheet.answer('GET /modules', { data: [byHand] });
  await sheet.click(deletes('second-one'));
  await hands.answered(true);
  await sheet.toast();
  await focusComes('[data-module-section] h3'); // after the last one the heading of the group
});

test('no module of our own yet: the group leads to the install; a list that did not load claims nothing', async () => {
  const hint = async () => (await sheet.t('settings.installModuleEmptyHint'));
  const leaf = async () => (await sheet.see('#module-toggles'))?.text ?? '';
  await openActive();
  assert.ok((await leaf()).includes(await hint()));
  await sheet.click('#module-toggles button', await sheet.t('settings.pageInstallModule'));
  assert.deepEqual((await sheet.navigated()).map(([path]) => path), ['/settings/modules/install']);

  sheet.answer(INFO, refusal(), 500);
  sheet.answer('GET /modules', refusal(), 500);
  await hands.open(ACTIVE);
  assert.ok((await sheet.see(switchOf('tasks')))?.checked, 'the built-in ones stand');
  assert.equal((await leaf()).includes(await hint()), false);

  sheet.answer('GET /preferences', refusal(), 500);
  await sheet.open(ACTIVE, { role: 'admin' });
  assert.equal(await sheet.see('#module-toggles'), null);
  assert.ok(!(await sheet.see('.settings-leaf [role="alert"]'))?.text.includes('SERVER TEXT'));
});

// ------------------------------------------------------------------ install: a module from GitHub or from a file

const INSTALL = '/settings/modules/install';
const URL_FIELD = '#module-install-url';
const card = (/** @type {'github' | 'zip'} */ kind) => `[data-install-card="${kind}"]`;
const FOUND = [{ id: 'lamp-a', name: 'Lampe <A>', version: '1.0.0', path: 'a' }, { id: 'lamp-b', name: 'Lampe B', path: '' }];

/** Opens the install sheet. @param {object} [info] */
async function openInstall(info = {}) {
  sheet.answer(INFO, { data: { webInstall: true, writable: true, persistent: true, maxZipMb: 2, ...info } });
  await hands.open(INSTALL);
  await listenToShell();
}
/** Chooses a file of this name and size. @param {string} name @param {number} [size] */
const chooseFile = (name, size = 2) => sheet.page.evaluate((fileName, bytes) => {
  const field = /** @type {HTMLInputElement} */ (document.querySelector('#module-install-file'));
  const transfer = new DataTransfer();
  transfer.items.add(new File([bytes === 2 ? '{}' : new Uint8Array(bytes)], fileName, { type: 'application/zip' }));
  field.files = transfer.files;
  field.dispatchEvent(new Event('change', { bubbles: true }));
}, name, size);
const installs = (/** @type {'github' | 'zip'} */ kind) => sheet.submit(`${card(kind)} [data-install-form]`);
const idle = (/** @type {string} */ button) => sheet.until('the button is free', (sel) => document.querySelector(sel) && !document.querySelector(sel)?.hasAttribute('aria-disabled'), button);

test('where the server takes no module, the sheet says why and shows the way by hand (#1671)', async () => {
  for (const [info, title, text] of /** @type {Array<[object, string, string]>} */ ([
    [{ writable: false, webInstall: false }, 'NotWritableTitle', 'NotWritableText'],
    [{ webInstall: false, persistent: false }, 'WebInstallOffTitle', 'WebInstallOffText'],
    [{ persistent: false }, 'NotWritableTitle', 'NotPersistentText'],
  ])) {
    await openInstall(info);
    const leaf = (await sheet.see('.settings-leaf'))?.text ?? '';
    for (const key of [title, text]) assert.ok(leaf.includes(await sheet.t(`settings.installModule${key}`)), `${JSON.stringify(info)}: ${key}`);
    const link = await sheet.see('.settings-leaf a.btn');
    assert.deepEqual([link?.attrs.target, link?.attrs.rel, /^https:\/\/github\.com\/.*MODULES\.md$/.test(link?.attrs.href ?? ''), await sheet.see(URL_FIELD)], ['_blank', 'noopener noreferrer', true, null]);
  }
  sheet.answer(INFO, refusal(), 500);
  await hands.open(INSTALL);
  assert.equal(await sheet.see(URL_FIELD), null);
  sheet.answer(INFO, { data: {} });
  await sheet.click('.settings-leaf button');
  await sheet.until('the form came', (sel) => document.querySelector(sel), URL_FIELD);
  assert.ok((await sheet.see('.settings-leaf'))?.text.includes(await sheet.t('settings.installModuleSecurityText')), 'the warning stands before the ways');
  assert.ok((await sheet.see(card('zip')))?.text.includes((await sheet.t('settings.installModuleZipHint', { max: 20 })).replace(/\s+/g, ' ')), 'without a limit of its own 20 MB');
});

test('an address installs a module: it is off, says so, leads on, and what could not come along is named', async () => {
  await openInstall();
  const ERROR = `${card('github')} [data-install-error]`;
  await installs('github');
  await sheet.says(ERROR, await sheet.t('settings.installModuleUrlRequired'));
  assert.deepEqual([await focused(URL_FIELD), sheet.takeWrites()], [true, []]);
  await sheet.fill(URL_FIELD, ' https://github.com/someone/lamps ');
  assert.equal((await sheet.see(ERROR))?.shown, false);

  sheet.answer('POST /modules/install/github', refusal('not_found', 404), 404);
  await installs('github');
  assert.deepEqual((await sheet.writes()).map(({ path, body }) => [path, body]), [['/modules/install/github', { url: 'https://github.com/someone/lamps' }]]);
  await sheet.until('the card says it', (sel) => document.querySelector(sel)?.checkVisibility(), ERROR);
  assert.ok(!(await sheet.see(ERROR))?.text.includes('SERVER TEXT'));

  sheet.answer('POST /modules/install/github', { data: { id: 'my-lamp', name: 'Lampen', version: '1.2.0' }, skipped: ['.github/<x>.yml'] }, 201);
  await sheet.hold('/modules/install/github');
  await installs('github');
  const BUTTON = `${card('github')} [data-install-button]`;
  assert.deepEqual([(await sheet.see(BUTTON))?.text, (await sheet.see(BUTTON))?.attrs['aria-disabled']], [await sheet.t('settings.installModuleInstalling'), 'true']);
  await installs('github');
  assert.equal(await sheet.heldCount(), 1, 'one at a time');
  await sheet.release();
  const RESULT = `${card('github')} [data-install-result]`;
  await sheet.until('it is there', (sel) => document.querySelector(sel)?.textContent?.trim(), RESULT);
  const result = (await sheet.see(RESULT))?.text ?? '';
  assert.ok(result.includes(await sheet.t('settings.installModuleSuccessDisabled')) && result.includes('1.2.0') && result.includes('.github/<x>.yml'), result);
  assert.deepEqual([(await sheet.see(URL_FIELD))?.value, (await sheet.see(BUTTON))?.text, await sheet.heldCount()], ['', await sheet.t('settings.installModuleButton'), 0]);
  await sheet.until('the shell reloads the modules', () => /** @type {any} */ (window).__shell.length === 1);
  await sheet.click('[data-install-open-active]');
  assert.deepEqual((await sheet.navigated()).map(([path]) => path), [ACTIVE]);
});

test('a module that is there already is replaced only after a yes, with both versions named', async () => {
  await openInstall();
  await sheet.fill(URL_FIELD, 'https://github.com/someone/lamps');
  sheet.answer('POST /modules/install/github', { ...refusal('exists', 409), existing: { id: 'my-lamp', name: 'Lampen', version: '1.0.0' }, incoming: { version: '1.2.0' } }, 409);
  await installs('github');
  await sheet.writes();
  const question = await hands.answered(false);
  assert.ok(question.includes(await sheet.t('settings.installModuleReplaceConfirm', { name: 'Lampen', from: '1.0.0', to: '1.2.0' })), question);
  assert.ok(question.includes(await sheet.t('settings.installModuleReplaceDetail')), question);
  assert.deepEqual([sheet.takeWrites(), (await sheet.see(URL_FIELD))?.value], [[], 'https://github.com/someone/lamps']);

  await installs('github');
  await sheet.writes();
  await sheet.until('the question opens', () => document.querySelector('dialog[open] #confirm-modal-ok'));
  sheet.answer('POST /modules/install/github', { data: { id: 'my-lamp', version: '1.2.0' }, replaced: true });
  await hands.answered(true);
  assert.deepEqual((await sheet.writes())[0].body, { url: 'https://github.com/someone/lamps', overwrite: true });
  await sheet.until('it is there', (sel) => document.querySelector(sel)?.textContent?.trim(), `${card('github')} [data-install-result]`);
  assert.ok((await sheet.see(`${card('github')} [data-install-result]`))?.text.includes(await sheet.t('settings.installModuleSuccessReplaced')));
});

test('the question to replace does not open over another dialog; the card says it instead (#2134)', async () => {
  await openInstall();
  await sheet.fill(URL_FIELD, 'https://github.com/someone/lamps');
  sheet.answer('POST /modules/install/github', { ...refusal('exists', 409), existing: { id: 'my-lamp' } }, 409);
  await sheet.hold('/modules/install/github');
  await installs('github');
  await sheet.until('the install is on its way', () => /** @type {any} */ (window).__settingsHeld() === 1);
  await hands.openAnother();
  await sheet.release();
  await sheet.until('the card says it', (sel) => /** @type {HTMLElement | null} */ (document.querySelector(sel))?.hidden === false, `${card('github')} [data-install-error]`);
  assert.equal(await sheet.see('#confirm-modal-ok'), null);
  await hands.anotherStays();
});

test('several modules in one archive are put up for choice; another address takes them away', async () => {
  const CHOICE = `${card('github')} [data-install-candidates]`;
  const SELECTED = `${CHOICE} [data-install-selected]`;
  await openInstall();
  await sheet.fill(URL_FIELD, 'https://github.com/someone/lamps');
  sheet.answer('POST /modules/install/github', { ...refusal('multiple', 422), candidates: FOUND }, 422);
  await installs('github');
  await sheet.writes();
  await sheet.until('the choice stands', (sel) => document.querySelector(sel)?.checkVisibility(), CHOICE);
  const meta = (/** @type {{ id: string, version?: string, path: string }} */ { id, version, path }, /** @type {string} */ unknown) => sheet.t('settings.installModuleCandidateMeta', { id, version: version || unknown, path: path || '/' });
  const unknown = await sheet.t('settings.installModuleVersionUnknown');
  assert.deepEqual(await sheet.page.$$eval(`${CHOICE} label`, (all) => all.map((el) => [el.querySelector('strong')?.textContent, el.querySelector('.form-hint')?.textContent])),
    [['Lampe <A>', await meta(FOUND[0], unknown)], ['Lampe B', await meta(FOUND[1], unknown)]]);
  assert.equal(await focused(`${CHOICE} input[value="0"]`), true);

  await sheet.click(SELECTED);
  await sheet.says(`${CHOICE} [data-candidate-error]`, await sheet.t('settings.installModuleCandidateRequired'));
  assert.deepEqual(sheet.takeWrites(), []);
  await sheet.click(`${CHOICE} input[value="1"]`);
  assert.equal((await sheet.see(`${CHOICE} [data-candidate-error]`))?.shown, false);
  sheet.answer('POST /modules/install/github', refusal('busy', 409), 409);
  await sheet.click(SELECTED);
  assert.deepEqual((await sheet.writes())[0].body, { url: 'https://github.com/someone/lamps', path: '' }, 'the root is a path too');
  await sheet.says(`${CHOICE} [data-candidate-error]`, await sheet.t('settings.installModuleErrorBusy'));
  await idle(SELECTED);

  sheet.answer('POST /modules/install/github', { data: { id: 'lamp-b' } }, 201);
  await sheet.click(SELECTED);
  await sheet.writes();
  await sheet.until('the choice is over', (sel) => /** @type {HTMLElement | null} */ (document.querySelector(sel))?.hidden, CHOICE);
  assert.equal(await focused('[data-install-open-active]'), true);

  sheet.answer('POST /modules/install/github', { ...refusal('multiple', 422), candidates: FOUND }, 422);
  await sheet.fill(URL_FIELD, 'https://github.com/someone/lamps');
  await installs('github');
  await sheet.until('the choice stands', (sel) => document.querySelector(sel)?.checkVisibility(), CHOICE);
  await sheet.fill(URL_FIELD, 'https://github.com/someone/other');
  assert.equal((await sheet.see(CHOICE))?.shown, false, 'they came from another archive');
});

test('a file is looked at before it is sent: no archive and one too large stay here, a good one goes up', async () => {
  const BUTTON = `${card('zip')} [data-install-button]`;
  const ERROR = `${card('zip')} [data-install-error]`;
  const FILE = `${card('zip')} [data-install-file]`;
  await openInstall();
  assert.deepEqual([(await sheet.see(BUTTON))?.disabled, (await sheet.see(FILE))?.shown], [true, false]);
  await chooseFile('bild.png');
  await sheet.says(ERROR, await sheet.t('settings.installModuleFileNotZip'));
  await chooseFile('gross.zip', 2 * 1024 * 1024 + 1);
  await sheet.says(ERROR, (await sheet.t('settings.installModuleFileTooLarge', { max: 2 })).replace(/\s+/g, ' '));
  assert.equal((await sheet.see(BUTTON))?.disabled, true);

  // Dropped on the field it is the same as chosen.
  await sheet.page.evaluate(() => {
    const zone = /** @type {HTMLElement} */ (document.querySelector('#module-install-dropzone'));
    const transfer = new DataTransfer();
    transfer.items.add(new File(['{}'], 'lampe.zip', { type: 'application/zip' }));
    zone.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    /** @type {any} */ (window).__zone = zone.classList.contains('settings-backup-dropzone--active');
    zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  assert.deepEqual([await sheet.page.evaluate('window.__zone'), (await sheet.see('#module-install-dropzone'))?.classes.includes('settings-backup-dropzone--active')], [true, false]);
  assert.deepEqual([(await sheet.see(FILE))?.text.startsWith('lampe.zip · '), (await sheet.see(ERROR))?.shown, (await sheet.see(BUTTON))?.disabled], [true, false, false]);

  sheet.answer('POST /modules/install/zip', { ...refusal('multiple', 422), candidates: FOUND }, 422);
  await installs('zip');
  assert.deepEqual((await sheet.writes()).map(({ path }) => path), ['/modules/install/zip']);
  await sheet.until('the choice stands', (sel) => document.querySelector(sel)?.checkVisibility(), `${card('zip')} [data-install-candidates]`);
  sheet.answer('POST /modules/install/zip', { data: { id: 'lamp-a', version: '1.0.0' } }, 201);
  await sheet.click(`${card('zip')} input[type="radio"][value="0"]`);
  await sheet.click(`${card('zip')} [data-install-selected]`);
  assert.deepEqual((await sheet.writes()).map(({ path }) => path), ['/modules/install/zip?path=a']);
  await sheet.until('it is there', (sel) => document.querySelector(sel)?.textContent?.trim(), `${card('zip')} [data-install-result]`);
  assert.deepEqual([(await sheet.see(FILE))?.shown, (await sheet.see(BUTTON))?.disabled], [false, true], 'the field is empty again');
});
