/**
 * Module: behaviour tests of the rights sheet (Phase 4, R1 admin)
 * Purpose: what admin-permissions (public/settings/pages/) shows and saves: the rights of a role
 *          and the exceptions of a member, one choice per module, dashboard tile and extra right,
 *          the overview of what differs, undo, reset, and what happens when answers fail or come
 *          late. Written against the sheet before its redraw with lit-html, so that the redraw
 *          changes no expectation.
 *
 * A CHOICE SAVES AT ONCE, AND THE WHOLE SET (R24, E11). The server replaces the rights of a role
 * with what the request carries. So the cases read the whole body: a value too many or too few is
 * a lock that was lifted or set by nobody.
 *
 * Run: npm run test:settings-admin-permissions-browser (builds the browser-test layout first)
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
  await sheet.page.evaluate('window.__openGate?.()');
  assert.deepEqual(await sheet.finish(), [], 'the page reported errors');
}, HOOK);

// The page goes with its browser: closing one that hangs would wait without an end.
after(async () => { await harness?.close(); }, HOOK);

const PATH = '/settings/admin/permissions';
const CATALOG = {
  roles: ['parent', 'child'],
  members: [
    { id: 7, display_name: 'Lina <b id="injected">Berg</b>', role: 'member', family_role: 'child', access_scope: 'full', avatar_color: '#FFE066' },
    { id: 8, display_name: 'Omar', role: 'admin', family_role: 'parent', access_scope: 'full', avatar_color: '#123456' },
    { id: 9, display_name: 'Guest', role: 'member', family_role: 'other', access_scope: 'split_guest' },
    { id: 10, display_name: 'Tablet', role: 'member', family_role: 'other', access_scope: 'display' },
  ],
  modules: [
    { key: 'tasks', labelKey: 'nav.tasks' },
    { key: 'notes', labelKey: 'nav.notes' },
    { key: 'calendar', labelKey: 'nav.calendar' },
    { key: 'ext:pool', label: 'Pool <i id="foreign">care</i>' },
  ],
  widgets: [
    { id: 'tasks', module: 'tasks' },
    { id: 'pool:level', module: 'ext:pool', label: 'Water level' },
    { id: 'weather' },
  ],
  capabilities: [
    { key: 'notes_manage_household_categories', module: 'notes', labelKey: 'settings.permCapabilityCalendarEditOthers', default: 'none' },
    { key: 'health_use_fasting', module: 'tasks', labelKey: 'settings.permCapabilityTasksReorder', default: 'allow' },
  ],
  childStart: null,
};
const NONE = { modules: {}, widgets: {}, capabilities: {} };

/** The rights the server holds, per subject. @param {Record<string, object>} rights */
function holds(rights) {
  for (const [subject, value] of Object.entries(rights)) sheet.answer(`GET /permissions/${subject}`, { data: { ...NONE, ...value } });
}
/** Opens the sheet; saving works. @param {{ catalog?: object, rights?: Record<string, object>, preferences?: object }} [world] */
async function open({ catalog = {}, rights = {}, preferences = {} } = {}) {
  sheet.answer('GET /permissions/catalog', { data: { ...CATALOG, ...catalog } });
  holds({ 'role/parent': {}, 'role/child': {}, 'user/7': {}, 'user/8': {}, ...rights });
  for (const subject of ['role/parent', 'role/child', 'user/7']) sheet.answer(`PUT /permissions/${subject}`, { data: {} });
  await hands.open(PATH, preferences);
  await sheet.until('the rights stand', () => document.querySelector('#perm-reset'));
}

/** The id of the choice of a row. @param {string} group */
const row = (group) => `[data-group="${group}"]`;
const TASKS = row('module:tasks');
const NOTES = row('module:notes');
const chosen = async (/** @type {string} */ group) => (await sheet.see(row(group)))?.value;
const heading = () => sheet.page.$eval('#perm-matrix h2', (el) => el.textContent);
const chips = () => sheet.page.$$eval('#perm-subjects button', (all) => all.map((el) => [el.textContent?.replace(/\s+/g, ' ').trim(), el.getAttribute('aria-pressed')]));
/** The words of the overview, one per entry. */
const overview = () => sheet.page.$$eval('.perm-summary__chip', (all) => all.map((el) => el.textContent?.replace(/\s+/g, ' ').trim()));
/** Changes to roles or members. @param {'role' | 'user'} which */
const mode = (which) => sheet.click(`[role="tab"][data-mode="${which}"]`);
/** Chooses whose rights stand below, and waits for them. @param {string} selector */
async function subject(selector) {
  await sheet.click(selector);
  await sheet.until('the subject stands', (sel) => document.querySelector(sel)?.getAttribute('aria-pressed') === 'true' && !document.querySelector('#perm-matrix :is(select, button):disabled:not(.is-locked *, [data-group="capability:ai_connect"])'), selector);
}
/** The body of the next save and where it went. */
async function saved() {
  const [{ method, path, body }] = await sheet.writes();
  assert.equal(method, 'PUT');
  return [path.replace('/permissions/', ''), body];
}

/**
 * Holds every request to `part` and lets them go one by one, in the order they came; the answer is
 * the one that stands when a request goes. A late answer is only late if the others came before it.
 * @param {string} part
 */
async function gate(part) {
  await sheet.page.evaluate((held) => {
    const win = /** @type {any} */ (window);
    const real = window.fetch;
    /** @type {Array<{ call: string, go: () => void }>} */
    const waiting = [];
    window.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.includes(held)) return real(input, init);
      return new Promise((resolve, reject) => { waiting.push({ call: `${init?.method ?? 'GET'} ${url}`, go: () => { real(input, init).then(resolve, reject); } }); });
    };
    win.__gated = () => waiting.map(({ call }) => call);
    win.__passOne = () => waiting.shift()?.go();
    win.__openGate = () => { window.fetch = real; for (const { go } of waiting.splice(0)) go(); win.__openGate = null; };
  }, part);
  return {
    /** @param {number} count */
    waiting: (count) => sheet.until(`${count} request(s) wait`, (n) => /** @type {any} */ (window).__gated().length === n, count),
    passOne: () => sheet.page.evaluate('window.__passOne()'),
    open: () => sheet.page.evaluate('window.__openGate?.()'),
  };
}

// ------------------------------------------------------------------ what stands there

test('the first role stands chosen, with one choice per module and its words', async () => {
  await open({ rights: { 'role/parent': { modules: { notes: 'read' } } } });
  const roles = [await sheet.t('settings.familyRoleParent'), await sheet.t('settings.familyRoleChild')];
  assert.deepEqual(await chips(), [[roles[0], 'true'], [roles[1], 'false']]);
  assert.equal(await heading(), roles[0]);
  assert.equal((await sheet.see('.perm-matrix__hint'))?.text, await sheet.t('settings.permRoleLegend'));
  assert.equal((await sheet.see('[role="tablist"]'))?.attrs['aria-label'], await sheet.t('settings.permModeLabel'));
  assert.deepEqual(await sheet.page.$$eval('[role="tab"]', (all) => all.map((el) => [el.textContent?.trim(), el.getAttribute('aria-selected')])),
    [[await sheet.t('settings.permByRole'), 'true'], [await sheet.t('settings.permByMember'), 'false']]);

  const words = await Promise.all(['permAccessNone', 'permAccessRead', 'permAccessWrite'].map((key) => sheet.t(`settings.${key}`)));
  assert.deepEqual(await sheet.page.$eval(TASKS, (el) => [...(/** @type {HTMLSelectElement} */ (el).options)].map((o) => [o.value, o.textContent?.trim()])),
    [['none', words[0]], ['read', words[1]], ['write', words[2]]]);
  assert.deepEqual([await chosen('module:tasks'), await chosen('module:notes')], ['write', 'read'], 'nothing set is full access');
  for (const [group, name] of [['module:tasks', await sheet.t('nav.tasks')], ['module:ext:pool', 'Pool <i id="foreign">care</i>']]) {
    assert.equal(await hands.named(row(group)), name);
    assert.equal((await sheet.see(row(group)))?.attrs['aria-label'], name);
  }
  assert.equal(await sheet.see('#foreign'), null, 'the name of a foreign module stays text');

  // The intro: one sentence, the rest behind "more".
  const intro = '.settings-section__intro';
  assert.ok((await sheet.see(intro))?.text.startsWith(await sheet.t('settings.permIntro')));
  assert.equal((await sheet.see(`${intro} details p`))?.shown, false);
  await sheet.click(`${intro} summary`);
  await sheet.says(`${intro} details p`, await sheet.t('settings.permIntroMore'));
});

test('tiles and extra rights stand folded below their module and start from the default of the catalog', async () => {
  await open();
  const more = '[data-perm-expand="tasks"]';
  const panel = `#${(await sheet.see(more))?.attrs['aria-controls']}`;
  assert.deepEqual([(await sheet.see(more))?.text, (await sheet.see(more))?.attrs['aria-expanded'], (await sheet.see(panel))?.shown], [await sheet.t('settings.permDetails'), 'false', false]);
  await sheet.click(more);
  assert.deepEqual([(await sheet.see(more))?.attrs['aria-expanded'], (await sheet.see(panel))?.shown], ['true', true]);
  assert.ok((await sheet.see(panel))?.text.includes(await sheet.t('settings.permCapabilitiesHeading')));
  assert.equal(await sheet.see('[data-perm-expand="calendar"]'), null, 'nothing below, nothing to open');

  assert.equal(await hands.named(row('widget:tasks')), await sheet.t('nav.tasks'));
  assert.equal(await hands.named(row('widget:pool:level')), 'Water level');
  assert.deepEqual(await sheet.page.$eval(row('widget:tasks'), (el) => [...(/** @type {HTMLSelectElement} */ (el).options)].map((o) => o.textContent?.trim())),
    [await sheet.t('settings.permWidgetBlocked'), await sheet.t('settings.permWidgetAllowed')]);
  assert.deepEqual(await sheet.page.$eval(row('capability:health_use_fasting'), (el) => [...(/** @type {HTMLSelectElement} */ (el).options)].map((o) => o.textContent?.trim())),
    [await sheet.t('settings.permCapabilityBlocked'), await sheet.t('settings.permCapabilityAllowed')]);
  assert.deepEqual([await chosen('widget:tasks'), await chosen('widget:weather'), await chosen('capability:health_use_fasting'), await chosen('capability:notes_manage_household_categories')], ['allow', 'allow', 'allow', 'none']);

  // Tiles without a module stand at the end, open.
  assert.equal((await sheet.see(row('widget:weather')))?.shown, true);
  assert.equal(await hands.named(row('widget:weather')), await sheet.t('settings.permWidgetWeather'));
  assert.equal((await sheet.see('.perm-modgroup--general .perm-modgroup__general-title'))?.text, await sheet.t('settings.permWidgetsHeading'));

  // Open stays open for the next role.
  await subject('[data-role="child"]');
  assert.deepEqual([(await sheet.see(more))?.attrs['aria-expanded'], (await sheet.see(panel))?.shown], ['true', true]);
  await sheet.click(more);
  assert.deepEqual([(await sheet.see(more))?.attrs['aria-expanded'], (await sheet.see(panel))?.shown], ['false', false]);
});

test('the overview names what differs from the default, and only that', async () => {
  await open();
  assert.equal((await sheet.see('.perm-summary--full'))?.text, await sheet.t('settings.permSummaryFull'));
  await open({ rights: { 'role/parent': {
    modules: { notes: 'read', 'ext:pool': 'none', tasks: 'write' }, widgets: { weather: 'none', 'pool:level': 'none' },
    capabilities: { notes_manage_household_categories: 'allow', health_use_fasting: 'none' },
  } } });
  const none = await sheet.t('settings.permAccessNone');
  assert.ok((await sheet.see('.perm-summary'))?.text.startsWith(await sheet.t('settings.permDeviationsLead')));
  assert.deepEqual(await overview(), [
    `${await sheet.t('nav.notes')} · ${await sheet.t('settings.permAccessRead')}`,
    `Pool <i id="foreign">care</i> · ${none}`,
    await sheet.t('settings.permWidgetWeather'),
    `${await sheet.t('settings.permCapabilityCalendarEditOthers')} · ${await sheet.t('settings.permWidgetAllowed')}`,
    `${await sheet.t('settings.permCapabilityTasksReorder')} · ${none}`,
  ], 'the tile of a locked module does not count twice');
  assert.equal(await sheet.see('#foreign'), null);
  const dots = await sheet.page.$$eval('.perm-summary__dot', (all) => all.map((el) => getComputedStyle(el).backgroundColor));
  const colour = (/** @type {string} */ token) => sheet.page.evaluate((name) => {
    const probe = document.body.appendChild(document.createElement('i'));
    probe.style.background = `var(${name})`;
    const seen = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return seen;
  }, token);
  assert.deepEqual(dots, [await colour('--module-notes'), await colour('--color-accent')], 'each module in its colour, a foreign one in that of the app');
});

test('the child role says what a new child account gets on top', async () => {
  await open({ catalog: { childStart: { modules: { notes: 'read', tasks: 'read', gone: 'none' }, capabilities: { health_use_fasting: 'none' } } } });
  assert.equal(await sheet.see('#perm-child-start'), null);
  await subject('[data-role="child"]');
  const list = `${await sheet.t('settings.permAccessRead')}: ${await sheet.t('nav.notes')}, ${await sheet.t('nav.tasks')}; ${await sheet.t('settings.permCapabilityBlocked')}: ${await sheet.t('settings.permCapabilityTasksReorder')}`;
  assert.equal((await sheet.see('#perm-child-start'))?.text, await sheet.t('settings.permChildRoleHint', { list }));
});

// The right to connect AI apps belongs to no module and shows only with the household switch (#4167).
const AI = 'capability:ai_connect';
const WITH_AI = {
  capabilities: [...CATALOG.capabilities, { key: 'ai_connect', module: null, labelKey: 'settings.permCapabilityAiConnect', default: 'none' }],
  childStart: { modules: { notes: 'read' }, capabilities: { ai_connect: 'none' } },
};

test('with the household switch off nothing speaks of AI apps, and a stored value goes back unharmed', async () => {
  for (const preferences of [{}, { ai_connect_enabled: false }, { ai_connect_enabled: 'true' }]) {
    await open({ catalog: WITH_AI, preferences, rights: { 'role/child': { capabilities: { ai_connect: 'allow' } } } });
    await subject('[data-role="child"]');
    assert.equal(await sheet.see(row(AI)), null);
    assert.deepEqual(await overview(), [], 'no chip for a right that opens nothing');
    assert.equal((await sheet.page.$$('.perm-modgroup--general')).length, 1, 'only the tiles without a module');
    assert.equal((await sheet.see('#perm-child-start'))?.text,
      await sheet.t('settings.permChildRoleHint', { list: `${await sheet.t('settings.permAccessRead')}: ${await sheet.t('nav.notes')}` }));
  }
  await sheet.choose(NOTES, 'read');
  assert.deepEqual(await saved(), ['role/child', { modules: { notes: 'read' }, widgets: {}, capabilities: { ai_connect: 'allow' } }]);

  // Preferences that cannot be read count as "off"; the rest of the sheet works.
  sheet.answer('GET /preferences', refusal(), 500);
  await sheet.open(PATH, { role: 'admin' });
  await sheet.until('the rights stand', () => document.querySelector('#perm-reset'));
  assert.equal(await sheet.see(row(AI)), null);
  assert.equal(await chosen('module:notes'), 'write');
});

test('with the switch on the right stands under General, says what it allows, and saves', async () => {
  await open({ catalog: WITH_AI, preferences: { ai_connect_enabled: true } });
  const name = await sheet.t('settings.permCapabilityAiConnect');
  assert.deepEqual(await sheet.page.$eval('.perm-modgroup--general', (el) => [el.querySelector('.perm-modgroup__general-title')?.textContent, el.querySelector('select')?.dataset.group]),
    [await sheet.t('settings.permGeneralHeading'), AI]);
  assert.equal(await hands.named(row(AI)), name);
  assert.equal((await sheet.see(row(AI)))?.shown, true);
  assert.equal(await sheet.page.$eval(row(AI), (el) => document.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent),
    `${await sheet.t('settings.permCapabilityAiConnectHint')} ${await sheet.t('settings.aiApps.minimumAge')}`);
  assert.deepEqual([await chosen(AI), await overview()], ['none', []], 'off until somebody allows it');

  await sheet.choose(row(AI), 'allow');
  assert.deepEqual(await saved(), ['role/parent', { modules: {}, widgets: {}, capabilities: { ai_connect: 'allow' } }]);
  assert.deepEqual(await overview(), [`${name} · ${await sheet.t('settings.permWidgetAllowed')}`]);
  await subject('[data-role="child"]');
  assert.ok((await sheet.see('#perm-child-start'))?.text.includes(`${await sheet.t('settings.permCapabilityBlocked')}: ${name}`));

  // An adult takes it from the role and can be excepted from it.
  const adult = { ...CATALOG.members[0], id: 11, display_name: 'Ada', family_role: 'parent' };
  await open({ catalog: { ...WITH_AI, members: [...CATALOG.members, adult] }, preferences: { ai_connect_enabled: true }, rights: { 'role/parent': { capabilities: { ai_connect: 'allow' } }, 'user/11': {} } });
  sheet.answer('PUT /permissions/user/11', { data: {} });
  await mode('user');
  await sheet.until('the members stand', () => document.querySelector('[data-user="11"]'));
  await subject('[data-user="11"]');
  assert.deepEqual([await chosen(AI), await overview()], ['inherit', [`${name} · ${await sheet.t('settings.permWidgetAllowed')}`]]);
  await sheet.choose(row(AI), 'none');
  assert.deepEqual(await saved(), ['user/11', { modules: {}, widgets: {}, capabilities: { ai_connect: 'none' } }]);
});

test('a child needs a permission of its own: the sheet shows what the server decides, not what the role says (#4201)', async () => {
  const described = () => sheet.page.$eval(row(AI), (el) => document.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent ?? '');
  await open({ catalog: WITH_AI, preferences: { ai_connect_enabled: true }, rights: { 'role/child': { capabilities: { ai_connect: 'allow' } } } });
  await subject('[data-role="child"]');
  const inRole = await sheet.see(row(AI));
  assert.deepEqual([await chosen(AI), inRole?.disabled, await overview()], ['none', true, []], 'the profile opens nothing');
  assert.ok((await described()).endsWith(await sheet.t('settings.aiApps.childRole')));
  await sheet.choose(NOTES, 'read');
  assert.deepEqual(await saved(), ['role/child', { modules: { notes: 'read' }, widgets: {}, capabilities: { ai_connect: 'allow' } }], 'the stored value goes back unharmed');

  await mode('user');
  await sheet.until('the members stand', () => document.querySelector('[data-user="7"]'));
  await subject('[data-user="7"]');
  assert.deepEqual([await chosen(AI), await overview()], ['none', []]);
  assert.ok((await described()).endsWith(await sheet.t('settings.aiApps.childOwn')));
  assert.deepEqual(await sheet.page.$$eval(`${row(AI)} option`, (all) => all.map((el) => /** @type {HTMLOptionElement} */ (el).value)), ['none', 'allow'], 'nothing to inherit');

  await sheet.choose(row(AI), 'allow');
  assert.deepEqual(await saved(), ['user/7', { modules: {}, widgets: {}, capabilities: { ai_connect: 'allow' } }]);
  assert.deepEqual(await overview(), [`${await sheet.t('settings.permCapabilityAiConnect')} · ${await sheet.t('settings.permWidgetAllowed')}`]);
  await sheet.until('the toast stands', () => document.querySelector('.toast button'));
  await sheet.click('.toast button');
  assert.deepEqual(await saved(), ['user/7', { modules: {}, widgets: {}, capabilities: {} }]);
  assert.equal(await chosen(AI), 'none');
});

test('on a phone the roles stand in one line that scrolls', async () => {
  const wide = /** @type {import('puppeteer').Viewport} */ (sheet.page.viewport());
  await sheet.page.setViewport({ ...wide, width: 360, height: 780 });
  try {
    await open({ catalog: { roles: ['parent', 'child', 'dad', 'mom', 'grandparent', 'relative', 'other'] } });
    const line = await sheet.page.$eval('#perm-subjects', (el) => ({
      tops: new Set([...el.children].map((chip) => Math.round(chip.getBoundingClientRect().top))).size,
      cut: [...el.children].filter((chip) => chip.scrollWidth > chip.clientWidth + 1).length,
      scrolls: el.scrollWidth > el.clientWidth, fades: el.classList.contains('u-scroll-fade'),
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    assert.deepEqual(line, { tops: 1, cut: 0, scrolls: true, fades: true, page: 0 });
  } finally {
    await sheet.page.setViewport(wide);
  }
});

// ------------------------------------------------------------------ choosing

test('a choice saves the whole set at once, says so and can be undone', async () => {
  await open({ rights: { 'role/parent': { modules: { notes: 'read' }, widgets: { weather: 'none' } } } });
  await sheet.choose(TASKS, 'read');
  assert.deepEqual(await saved(), ['role/parent', { modules: { notes: 'read', tasks: 'read' }, widgets: { weather: 'none' }, capabilities: {} }]);
  await sheet.until('the toast stands', () => document.querySelector('.toast button'));
  assert.equal((await sheet.see('.toast span'))?.text, await sheet.t('settings.permSaved', { name: await sheet.t('settings.familyRoleParent') }));
  assert.ok((await overview()).includes(`${await sheet.t('nav.tasks')} · ${await sheet.t('settings.permAccessRead')}`));
  assert.ok((await sheet.see('.toast button'))?.text.includes(await sheet.t('common.undo')));
  await sheet.click('.toast button');
  assert.deepEqual(await saved(), ['role/parent', { modules: { notes: 'read' }, widgets: { weather: 'none' }, capabilities: {} }], 'undo leaves nothing behind');
  assert.equal(await chosen('module:tasks'), 'write');
  assert.equal((await overview()).length, 2);
});

test('new rights may make new readers: the own account is read again', async () => {
  await open();
  await hands.quiet();
  sheet.takeRequests();
  await sheet.choose(TASKS, 'read');
  await sheet.until('the toast stands', () => document.querySelector('.toast'));
  assert.deepEqual(sheet.takeRequests().map(({ method, path }) => `${method} ${path}`), ['PUT /permissions/role/parent', 'GET /auth/me']);
});

test('tiles, extra rights and foreign modules save under their whole key', async () => {
  await open();
  await sheet.choose(row('widget:pool:level'), 'none');
  assert.deepEqual((await saved())[1], { modules: {}, widgets: { 'pool:level': 'none' }, capabilities: {} });
  await sheet.choose(row('capability:notes_manage_household_categories'), 'allow');
  assert.deepEqual((await saved())[1], { modules: {}, widgets: { 'pool:level': 'none' }, capabilities: { notes_manage_household_categories: 'allow' } });
  await sheet.choose(row('module:ext:pool'), 'none');
  assert.deepEqual((await saved())[1].modules, { 'ext:pool': 'none' }, '#1009: not only "ext"');
  // Its tile goes with it, and says why.
  assert.equal((await sheet.see(row('widget:pool:level')))?.disabled, true);
  assert.ok((await sheet.see(`.perm-row--widget:has(${row('widget:pool:level')})`))?.text.includes(await sheet.t('settings.permModuleLockedHint')));
  assert.equal((await sheet.see(row('widget:tasks')))?.disabled, false);
  await sheet.choose(row('module:ext:pool'), 'read');
  await saved();
  assert.deepEqual([(await sheet.see(row('widget:pool:level')))?.disabled, await chosen('widget:pool:level')], [false, 'none'], 'free again, with its own value');
});

test('a choice that could not be saved goes back to what the server holds', async () => {
  await open({ rights: { 'role/parent': { modules: { tasks: 'read' } } } });
  sheet.answer('PUT /permissions/role/parent', refusal(), 500);
  for (const [group, value, before] of [['module:tasks', 'none', 'read'], ['module:notes', 'none', 'write'], ['widget:weather', 'none', 'allow'],
    ['capability:health_use_fasting', 'none', 'allow'], ['capability:notes_manage_household_categories', 'allow', 'none']]) {
    await sheet.choose(row(group), value);
    await hands.failedToast();
    assert.equal(await chosen(group), before, group);
  }
  assert.equal((await overview()).length, 1);
  sheet.answer('PUT /permissions/role/parent', { data: {} });
  sheet.takeRequests();
  await sheet.choose(NOTES, 'read');
  assert.deepEqual((await saved())[1], { modules: { tasks: 'read', notes: 'read' }, widgets: {}, capabilities: {} });
});

test('choices save one after another; a failed one takes back no newer choice of its row and travels with no other', async () => {
  await open();
  let line = await gate('/permissions/role/parent');
  await sheet.choose(TASKS, 'read');
  await line.waiting(1);
  await sheet.choose(TASKS, 'none');
  await sheet.choose(NOTES, 'read');
  await line.waiting(1); // the others wait for the first
  sheet.answer('PUT /permissions/role/parent', refusal(), 500);
  await line.passOne();
  await hands.failedToast();
  await line.waiting(1);
  sheet.answer('PUT /permissions/role/parent', { data: {} });
  await line.passOne();
  await line.waiting(1);
  await line.open();
  const bodies = (await sheet.writes(3)).map(({ body }) => body.modules);
  assert.deepEqual(bodies.slice(1), [{ tasks: 'none', notes: 'read' }, { tasks: 'none', notes: 'read' }]);
  assert.equal(await chosen('module:tasks'), 'none', 'the lock stands');

  await open();
  line = await gate('/permissions/role/parent');
  await sheet.choose(TASKS, 'read');
  await line.waiting(1);
  await sheet.choose(NOTES, 'none');
  sheet.answer('PUT /permissions/role/parent', refusal(), 500);
  await line.passOne();
  await hands.failedToast();
  await line.waiting(1);
  sheet.answer('PUT /permissions/role/parent', { data: {} });
  await line.open();
  assert.deepEqual((await sheet.writes(2))[1].body.modules, { notes: 'none' }, 'what failed is not sent again by the next');
  assert.deepEqual([await chosen('module:tasks'), await chosen('module:notes')], ['write', 'none']);
});

test('undo of an older choice leaves a newer one of the same row alone', async () => {
  await open();
  await sheet.choose(TASKS, 'read');
  await saved();
  await sheet.until('the toast stands', () => document.querySelector('.toast button'));
  // The button outlives its toast here, as it does under a slow finger.
  await sheet.page.evaluate(() => { /** @type {any} */ (window).__undo = document.querySelector('.toast button'); });
  await sheet.choose(TASKS, 'none');
  await saved();
  await sheet.page.evaluate(() => { /** @type {any} */ (window).__undo.click(); });
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  assert.deepEqual(sheet.takeWrites(), []);
  assert.equal(await chosen('module:tasks'), 'none');
});

// ------------------------------------------------------------------ reset

test('reset asks first, then clears the set', async () => {
  await open({ rights: { 'role/parent': { modules: { tasks: 'read' }, widgets: { weather: 'none' } } } });
  assert.equal((await sheet.see('#perm-reset'))?.text, await sheet.t('settings.permResetSubject'));
  await sheet.page.focus('#perm-reset');
  await sheet.click('#perm-reset');
  await sheet.until('the question opens', () => document.querySelector('dialog[open] #confirm-modal-ok'));
  assert.ok((await sheet.see('#confirm-modal-ok'))?.classes.some((/** @type {string} */ name) => name.startsWith('btn--danger')), 'it lifts locks');
  const name = await sheet.t('settings.familyRoleParent');
  const words = await hands.answered(false);
  assert.ok(words.includes(await sheet.t('settings.permResetConfirm', { name })) && words.includes(await sheet.t('settings.permResetConfirmDetail')), words);
  assert.deepEqual([sheet.takeWrites(), await chosen('module:tasks')], [[], 'read']);

  await hands.dialogGone();
  await sheet.click('#perm-reset');
  await hands.answered(true);
  assert.deepEqual(await saved(), ['role/parent', NONE]);
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.permSaved', { name })]);
  assert.deepEqual([await chosen('module:tasks'), await chosen('widget:weather')], ['write', 'allow']);
  assert.ok(await sheet.see('.perm-summary--full'));
  await hands.dialogGone();
  await sheet.until('the focus is back on the new button', () => document.activeElement?.id === 'perm-reset');
});

test('a reset that failed gives the rights back', async () => {
  await open({ rights: { 'role/parent': { modules: { tasks: 'read' } } } });
  sheet.answer('PUT /permissions/role/parent', refusal(), 500);
  const line = await gate('/permissions/role/parent');
  await sheet.page.focus('#perm-reset');
  await sheet.click('#perm-reset');
  await hands.answered(true);
  await line.waiting(1);
  // The answer comes after the question has gone: nobody else puts the focus back then.
  await hands.dialogGone();
  await line.open();
  await hands.failedToast();
  await sheet.until('the old rights stand again', (sel) => /** @type {HTMLSelectElement} */ (document.querySelector(sel)).value === 'read', TASKS);
  await hands.dialogGone();
  await sheet.until('the focus is back on the new button', () => document.activeElement?.id === 'perm-reset');
});

test('a reset that ends after someone moved on leaves the rights of the next role alone', async () => {
  await open({ rights: { 'role/parent': { modules: { tasks: 'read', notes: 'none' } } } });
  const line = await gate('/permissions/role/parent');
  await sheet.click('#perm-reset');
  await hands.answered(true);
  await line.waiting(1);
  await hands.dialogGone();
  await subject('[data-role="child"]');
  await line.open();
  await sheet.writes();
  await hands.quiet();
  assert.deepEqual([await heading(), await chosen('module:tasks'), await chosen('module:notes')], [await sheet.t('settings.familyRoleChild'), 'write', 'write']);
  await sheet.choose(TASKS, 'none');
  assert.deepEqual(await saved(), ['role/child', { modules: { tasks: 'none' }, widgets: {}, capabilities: {} }]);
});

// ------------------------------------------------------------------ members

test('a member starts from nobody chosen; guests and tablets are not offered', async () => {
  await open();
  await mode('user');
  await sheet.says('#perm-matrix', await sheet.t('settings.permSelectMemberPrompt'));
  assert.deepEqual(await sheet.page.$$eval('[role="tab"]', (all) => all.map((el) => el.getAttribute('aria-selected'))), ['false', 'true']);
  assert.deepEqual((await chips()).map(([, pressed]) => pressed), ['false', 'false']);
  assert.deepEqual(await sheet.page.$$eval('.perm-chip__name', (all) => all.map((el) => el.textContent)), ['Lina <b id="injected">Berg</b>', 'Omar']);
  assert.equal(await sheet.see('#injected'), null);
  assert.equal((await sheet.see('[data-user="8"] .perm-chip__badge'))?.text, await sheet.t('settings.systemAdminBadge'));
  assert.equal(await sheet.see('[data-user="7"] .perm-chip__badge'), null);
  assert.equal((await sheet.see('[data-user="8"] .perm-chip__avatar'))?.text, 'O');
  assert.deepEqual(await sheet.page.$$eval('.perm-chip__avatar', (all) => all.map((el) => [getComputedStyle(el).backgroundColor, el.classList.contains('perm-chip__avatar--ink')])),
    [['rgb(255, 224, 102)', true], ['rgb(18, 52, 86)', false]], 'dark letters on a light colour');

  const picture = 'data:image/png;base64,iVBORw0KGgo=';
  await open({ catalog: { members: [{ ...CATALOG.members[0], avatar_data: picture }] } });
  await mode('user');
  await sheet.until('the picture stands', () => document.querySelector('.perm-chip__avatar img'));
  assert.deepEqual([(await sheet.see('.perm-chip__avatar img'))?.attrs.src, (await sheet.see('.perm-chip__avatar img'))?.attrs.alt], [picture, '']);

  await open({ catalog: { members: [CATALOG.members[2]] } });
  await mode('user');
  await sheet.says('#perm-subjects', await sheet.t('settings.permNoMembers'));
});

test('a member inherits from the role until something else is chosen', async () => {
  await open({ rights: { 'role/child': { modules: { tasks: 'read', notes: 'none' }, widgets: { weather: 'none' }, capabilities: { health_use_fasting: 'none' } }, 'user/7': { modules: { notes: 'write' } } } });
  await mode('user');
  await sheet.until('the members stand', () => document.querySelector('[data-user="7"]'));
  await subject('[data-user="7"]');
  assert.equal(await heading(), 'Lina <b id="injected">Berg</b>');
  assert.equal((await sheet.see('.perm-matrix__hint'))?.text, await sheet.t('settings.permMemberLegend'));
  const inherit = await sheet.t('settings.permInherit');
  for (const group of ['module:tasks', 'widget:weather', 'capability:health_use_fasting']) {
    assert.deepEqual([await chosen(group), (await sheet.see(row(group)))?.option], ['inherit', inherit], group);
  }
  assert.equal(await chosen('module:notes'), 'write');
  assert.ok((await sheet.see(`.perm-row--module:has(${TASKS})`))?.text.includes(await sheet.t('settings.permInheritedHint', { value: await sheet.t('settings.permAccessRead') })));
  assert.deepEqual(await overview(), [
    `${await sheet.t('nav.tasks')} · ${await sheet.t('settings.permAccessRead')}`, await sheet.t('settings.permWidgetWeather'),
    `${await sheet.t('settings.permCapabilityTasksReorder')} · ${await sheet.t('settings.permAccessNone')}`,
  ], 'the overview counts what is inherited');

  sheet.takeRequests();
  await sheet.choose(TASKS, 'none');
  assert.deepEqual(await saved(), ['user/7', { modules: { notes: 'write', tasks: 'none' }, widgets: {}, capabilities: {} }]);
  await sheet.choose(NOTES, 'inherit');
  assert.deepEqual((await saved())[1], { modules: { tasks: 'none' }, widgets: {}, capabilities: {} }, '"inherit" is no value of its own');
  sheet.answer('PUT /permissions/user/7', refusal(), 500);
  await sheet.takeToasts();
  await sheet.choose(row('widget:weather'), 'allow');
  await sheet.until('the choice is taken back', (sel) => /** @type {HTMLSelectElement} */ (document.querySelector(sel)).value === 'inherit', row('widget:weather'));
});

test('the rights of an administrator cannot be cut, and the sheet says so', async () => {
  await open();
  await mode('user');
  await sheet.until('the members stand', () => document.querySelector('[data-user="8"]'));
  await subject('[data-user="8"]');
  await sheet.says('#perm-matrix', await sheet.t('settings.permAdminBadgeHint'));
  assert.equal(await sheet.see('#perm-matrix select'), null);
});

// ------------------------------------------------------------------ failures and late answers

test('without the catalog the sheet offers another try', async () => {
  sheet.answer('GET /permissions/catalog', refusal(), 500);
  await hands.open(PATH);
  await sheet.says('#perm-matrix [role="alert"]', await sheet.t('common.errorServer'));
  sheet.answer('GET /permissions/catalog', { data: CATALOG });
  holds({ 'role/parent': {} });
  await sheet.click('#perm-matrix button');
  await sheet.until('the rights stand', () => document.querySelector('#perm-reset'));
  assert.equal((await chips()).length, 2);
});

test('rights that could not be read never look like full access', async () => {
  sheet.expectError(/\[Permissions\] subject load failed/);
  await open();
  sheet.answer('GET /permissions/role/child', refusal(), 500);
  await sheet.click('[data-role="child"]');
  await sheet.says('#perm-matrix [role="alert"]', await sheet.t('settings.permLoadError'));
  assert.deepEqual([await sheet.see('#perm-matrix select'), await sheet.see('#perm-reset')], [null, null]);
  holds({ 'role/child': { modules: { tasks: 'read' } } });
  await sheet.click('#perm-matrix button');
  await sheet.until('the rights stand', () => document.querySelector('#perm-reset'));
  assert.equal(await chosen('module:tasks'), 'read');
});

test('while the rights of the next one come, those on the screen are locked', async () => {
  await open();
  await sheet.hold('/permissions/role/child');
  await sheet.click('[data-role="child"]');
  await sheet.until('the request waits', () => /** @type {any} */ (window).__settingsHeld() === 1);
  assert.equal(await sheet.page.$$eval('#perm-matrix :is(select, #perm-reset)', (all) => all.filter((el) => !(/** @type {HTMLSelectElement} */ (el)).disabled).length), 0);
  await sheet.choose(TASKS, 'none');
  await sheet.click('#perm-reset');
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  assert.deepEqual([sheet.takeWrites(), await sheet.see('dialog')], [[], null]);
  await sheet.release();
  await sheet.until('the rights stand', () => !document.querySelector('#perm-reset')?.hasAttribute('disabled'));
  assert.equal(await heading(), await sheet.t('settings.familyRoleChild'));
});

test('a role that answers late does not write into the member chosen meanwhile', async () => {
  await open({ rights: { 'user/7': { modules: { tasks: 'read' } } } });
  await mode('user');
  await sheet.until('the members stand', () => document.querySelector('[data-user="7"]'));
  holds({ 'role/parent': { modules: { tasks: 'none' }, widgets: { weather: 'none' } } });
  const line = await gate('/permissions/role/parent');
  await mode('role');
  await line.waiting(1);
  await subject('[data-user="7"]'); // the chips of the members still stand
  await line.open();
  await hands.quiet();
  assert.deepEqual([await heading(), await chosen('module:tasks')], ['Lina <b id="injected">Berg</b>', 'read']);
  await sheet.choose(NOTES, 'none');
  assert.deepEqual(await saved(), ['user/7', { modules: { tasks: 'read', notes: 'none' }, widgets: {}, capabilities: {} }]);
});
