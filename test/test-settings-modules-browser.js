/**
 * Module: behaviour tests of the personal sections in the module sheets, of the
 *         notifications and of both weather sheets (Phase 4, R2 T1)
 * Purpose: what personal-calendar, -calendar-subscriptions, -feeds, -tasks, -health,
 *          -schedule, -weather, admin-weather and notifications (public/settings/pages/)
 *          show and send. Written against the sheets before their redraw with lit-html, so
 *          that the redraw changes no expectation.
 *
 * The neighbours of a section on its sheet (household settings, sync accounts) read the
 * seed; the section under test reads stubs. This page has no service worker: a stand-in for
 * the browser's three push interfaces takes its place.
 *
 * Run: npm run test:settings-modules-browser (builds the browser-test layout first)
 * Dependencies: test/settings-sheet-harness.js, test/document-guards-harness.js
 */

import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startHarness } from './document-guards-harness.js';
import { openSheetPage, refusal, PREFERENCES } from './settings-sheet-harness.js';

// The page-side `import(path)` calls are browser URLs, but test:db-isolation
// cannot tell them from a Node import that might reach server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {Awaited<ReturnType<typeof openSheetPage>>} */
let sheet;

/** `--test-timeout` ends a case, not a hook: a page that hangs must not hold the job. */
const HOOK = { timeout: 60_000 };

before(async () => {
  harness = await startHarness();
  sheet = await openSheetPage(harness);
  await resetPush();
}, { timeout: 120_000 });

afterEach(async () => {
  assert.deepEqual(await sheet.finish(), [], 'the page reported errors');
}, HOOK);

// The page goes with its browser: closing one that hangs would wait without an end.
after(async () => { await harness?.close(); }, HOOK);

/**
 * Opens a sheet as `role` with these preferences.
 * @param {string} path @param {object} [preferences] @param {string} [role]
 */
async function open(path, preferences = {}, role = 'member') {
  sheet.answer('GET /preferences', { data: { ...PREFERENCES, ...preferences } });
  await sheet.open(path, { role });
}

/** Answers the writes to the preferences. @param {object} [data] */
const savesAs = (data = {}) => sheet.answer('PUT /preferences', { data });

/** The bodies written to the preferences since the last look. */
const saved = () => sheet.takeWrites().filter(({ path }) => path === '/preferences').map(({ body }) => body);

/** Waits for a toast that says a save failed, in the words of the app. */
async function failedToast() {
  const [type, text] = await sheet.toast();
  assert.equal(type, 'danger');
  assert.ok(text && !text.includes('SERVER TEXT'), text);
}

// ------------------------------------------------------------------ calendar: defaults

const CALENDAR = '/settings/modules/calendar';
const TARGETS = {
  google: [{ id: 'a@b', name: 'Google Privat', calendarId: 'a@b', summary: 'Google Privat' }],
  caldav: [{ accountId: 3, accountName: 'Nextcloud', calendarUrl: 'https://dav/x', calendarName: 'Arbeit' }],
};

test('reminders for new events are chips: at most five, saved together, taken back on a failure (R17)', async () => {
  sheet.answer('GET /calendar/sync-targets', { data: { google: [], caldav: [] } });
  await open(CALENDAR, { calendar_default_reminders: [60] });
  const pressed = () => sheet.page.$$eval('#calendar-default-reminders button', (chips) => chips.filter((c) => c.getAttribute('aria-pressed') === 'true').map((c) => {
    if (!c.classList.contains('filter-chip--active')) throw new Error('pressed, but not drawn as such');
    return Number(/** @type {HTMLElement} */ (c).dataset.value);
  }));
  const press = (/** @type {number} */ value) => sheet.click(`#calendar-default-reminders [data-value="${value}"]`);
  assert.equal(await sheet.page.$$eval('#calendar-default-reminders button', (chips) => chips.length), 7);
  assert.equal(await sheet.page.$$eval('#calendar-default-reminders input', (inputs) => inputs.length), 0);
  assert.equal((await sheet.see('#calendar-default-reminders')).attrs.role, 'group');
  assert.deepEqual(await pressed(), [60]);
  savesAs();
  await press(1440);
  await press(0);
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.calendarDefaultsSaved')]);
  assert.deepEqual(saved(), [{ calendar_default_reminders: [0, 60, 1440] }], 'one save for both, in order');

  sheet.answer('PUT /preferences', refusal(undefined, 500), 500);
  await press(60);
  await failedToast();
  assert.deepEqual(await pressed(), [0, 60, 1440], 'back to what is saved');
  savesAs();
  await press(15);
  await press(2880);
  await press(10080);
  assert.deepEqual(await sheet.toast(), ['warning', await sheet.t('settings.calendarDefaultRemindersMax', { count: 5 })]);
  assert.deepEqual(await pressed(), [0, 15, 60, 1440, 2880]);
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.calendarDefaultsSaved')]);
  assert.deepEqual(saved().at(-1), { calendar_default_reminders: [0, 15, 60, 1440, 2880] }, 'the one too many is not sent');
});

test('assigning new events to me and their calendar save on choosing, for me only', async () => {
  sheet.answer('GET /calendar/sync-targets', { data: TARGETS });
  await open(CALENDAR, { calendar_default_target: 'outlook:gone' });
  const section = await sheet.see('#settings-section-personal-calendar');
  assert.ok(section.text.includes(await sheet.t('settings.calendarDefaultsScopeHint')));
  assert.equal((await sheet.see('#calendar-default-target')).value, 'outlook:gone', 'a target that is gone stays named');
  assert.equal((await sheet.see('#calendar-default-target-outlook-hint')).shown, true);
  assert.deepEqual(await sheet.page.$$eval('#calendar-default-target optgroup', (groups) => groups.map((g) => /** @type {HTMLOptGroupElement} */ (g).label).filter((l) => l.endsWith('Nextcloud')).length), 1);
  savesAs();
  await sheet.click('#calendar-default-assign-me');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.calendarDefaultsSaved')]);
  const own = await sheet.page.$$eval('#calendar-default-target option', (options) => options.map((o) => /** @type {HTMLOptionElement} */ (o).value).find((v) => v.startsWith('caldav:')));
  await sheet.choose('#calendar-default-target', own ?? '');
  assert.equal((await sheet.see('#calendar-default-target-outlook-hint')).shown, false);
  await sheet.toast();
  assert.deepEqual(saved(), [{ calendar_default_assign_me: true }, { calendar_default_target: own }]);
  sheet.answer('PUT /preferences', refusal(undefined, 500), 500);
  await sheet.click('#calendar-default-assign-me');
  await failedToast();
  assert.equal((await sheet.see('#calendar-default-assign-me')).checked, true);
  await sheet.choose('#calendar-default-target', 'outlook:gone');
  await failedToast();
  assert.deepEqual([(await sheet.see('#calendar-default-target')).value, (await sheet.see('#calendar-default-target-outlook-hint')).shown], [own, false]);

  sheet.answer('GET /calendar/sync-targets', { data: { google: [], caldav: [] } });
  await open(CALENDAR);
  assert.equal(await sheet.see('#calendar-default-target'), null, 'no choice without a second target');
});

// ------------------------------------------------------------------ calendar: subscriptions

const HOLIDAYS = { id: 4, name: 'Feiertage <b>', color: '#123456', shared: 0, created_by: null, last_sync: null, default_assignee_user_ids: [] };

/** Opens the calendar sheet with these subscriptions. @param {object[]} subs @param {string} [role] */
async function openSubscriptions(subs, role = 'admin') {
  sheet.answer('GET /calendar/subscriptions', { data: subs });
  sheet.answer('GET /calendar/calendars', { data: [{ id: 1, name: 'Familie', color: '#0E7490', is_default: true }, { id: 2, name: 'Schule', color: '#B91C1C' }] });
  await open(CALENDAR, {}, role);
}
const ROW = '#ics-accounts li';

/** Edit and Delete stand behind the row's "More" button (#1800). @param {'edit-subscription' | 'delete-subscription'} action */
async function chooseInMenu(action) {
  await sheet.click(`${ROW} .popover-menu__trigger`);
  const entry = `${ROW} .popover-menu:popover-open [data-action="${action}"]`;
  await sheet.until('the menu opens', (sel) => document.querySelector(sel), entry);
  await sheet.click(entry);
}

test('a calendar is subscribed to from the sheet, by every member, and its state stands in the list', async () => {
  await openSubscriptions([], 'member');
  await sheet.says('#ics-accounts', await sheet.t('settings.ics.empty'));
  assert.equal((await sheet.see('#ics-add-form')).shown, false);
  await sheet.click('#ics-add-btn');
  assert.equal(await sheet.page.evaluate(() => document.activeElement?.id), 'ics-url');
  await sheet.fill('#ics-url', ' https://x.test/a.ics ');
  await sheet.fill('#ics-name', 'Ferien');
  await sheet.click('#ics-shared');
  sheet.answer('POST /calendar/subscriptions', refusal(undefined, 500), 500);
  await sheet.submit('#ics-add-form');
  await sheet.until('the form says why', () => document.querySelector('#ics-add-error')?.checkVisibility());
  assert.ok(!(await sheet.see('#ics-add-error')).text.includes('SERVER TEXT'));
  sheet.takeWrites();
  sheet.answer('POST /calendar/subscriptions', { data: { ...HOLIDAYS, id: 9, name: 'Ferien', shared: 1, created_by: -1 } });
  await sheet.submit('#ics-add-form');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.ics.addedToast')]);
  const [{ body }] = sheet.takeWrites();
  assert.deepEqual({ ...body, color: typeof body.color }, { url: 'https://x.test/a.ics', name: 'Ferien', color: 'string', shared: true, default_assignee_user_ids: [], reminder_offsets: [] });
  const row = await sheet.see(ROW);
  assert.ok(row.text.includes('Ferien') && row.text.includes(await sheet.t('settings.ics.badges.shared')) && row.text.includes(await sheet.t('settings.ics.status.never')), row.text);
  assert.equal(await sheet.see(`${ROW} button`), null, 'what someone else subscribed to is theirs to change');
  assert.equal((await sheet.see('#ics-add-form')).shown, false);
});

test('a subscription is synced, renamed and removed from its row; a removal asks first', async () => {
  await openSubscriptions([HOLIDAYS]);
  assert.ok((await sheet.see(ROW)).text.includes('Feiertage <b>'), 'the name is text');
  const buttons = await sheet.page.$$eval(`${ROW} button`, (all) => all.filter((b) => b.checkVisibility()).map((b) => b.getAttribute('aria-label')));
  assert.deepEqual(buttons, [await sheet.t('settings.ics.actions.syncNamed', { name: HOLIDAYS.name }), await sheet.t('common.moreActionsNamed', { name: HOLIDAYS.name })]);
  const entries = await sheet.page.$$eval(`${ROW} [role="menuitem"]`, (all) => all.map((b) => b.textContent?.trim()));
  assert.deepEqual(entries, [await sheet.t('common.edit'), await sheet.t('common.delete')]);
  sheet.answer('POST /calendar/subscriptions/4/sync', { data: { ...HOLIDAYS, last_sync: '2026-10-01T10:00:00Z' } });
  await sheet.click(`${ROW} button`);
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.ics.syncedToast')]);
  assert.ok((await sheet.see(ROW)).text.includes(await sheet.t('settings.ics.status.lastSync')));

  sheet.takeWrites();
  await chooseInMenu('edit-subscription');
  await sheet.until('the dialog opens', () => document.querySelector('dialog[open] #ics-edit-form'));
  assert.equal((await sheet.see('#ics-edit-name')).value, HOLIDAYS.name);
  await sheet.fill('#ics-edit-name', '');
  await sheet.submit('#ics-edit-form');
  assert.ok(await sheet.fieldError('#ics-edit-name'));
  assert.deepEqual(sheet.takeWrites(), []);
  await sheet.fill('#ics-edit-name', 'Neu');
  sheet.answer('PATCH /calendar/subscriptions/4', { data: { ...HOLIDAYS, name: 'Neu' } });
  await sheet.submit('#ics-edit-form');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.ics.updatedToast')]);
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ name: 'Neu', color: '#123456', shared: false }], 'people nobody touched stay out of it');
  await sheet.until('the dialog closes', () => !document.querySelector('dialog[open]'));

  sheet.answer('DELETE /calendar/subscriptions/4', { ok: true });
  await chooseInMenu('delete-subscription');
  const asked = await sheet.answerQuestion(false);
  assert.ok(asked.includes(await sheet.t('settings.ics.confirm_delete_detail')));
  assert.deepEqual(sheet.takeWrites(), []);
  await chooseInMenu('delete-subscription');
  await sheet.answerQuestion(true);
  await sheet.toast();
  assert.deepEqual(sheet.takeWrites().map(({ method, path }) => `${method} ${path}`), ['DELETE /calendar/subscriptions/4']);
  await sheet.says('#ics-accounts', await sheet.t('settings.ics.empty'));
});

test('a late answer to an edit closes its own dialog, not the one that is open by then (#1997)', async () => {
  await openSubscriptions([HOLIDAYS]);
  await chooseInMenu('edit-subscription');
  await sheet.until('the dialog opens', () => document.querySelector('dialog[open] #ics-edit-form'));
  sheet.answer('PATCH /calendar/subscriptions/4', { data: HOLIDAYS });
  await sheet.hold('/calendar/subscriptions/4');
  await sheet.submit('#ics-edit-form');
  assert.equal(await sheet.heldCount(), 1);
  await sheet.page.evaluate(`(async () => {
    const { openModal } = await import('/components/modal/index.js');
    openModal({ title: 'x', content: '<p id="another-dialog">x</p>' });
  })()`);
  await sheet.until('the other dialog stands', () => document.querySelector('dialog[open] #another-dialog'));
  await sheet.release();
  assert.equal((await sheet.toast())[0], 'success');
  await sheet.page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 400); }));
  assert.ok(await sheet.see('dialog[open] #another-dialog'));
  await sheet.page.evaluate(`import('/components/modal/index.js').then(({ closeModal }) => closeModal({ force: true }))`);
  await sheet.until('it closes', () => !document.querySelector('dialog[open]'));
});

test('an import takes a file or an address, and a new calendar only as long as the import holds', async () => {
  await openSubscriptions([]);
  assert.equal((await sheet.see('#cal-import-calendar')).option, 'Familie');
  assert.equal((await sheet.see('#cal-import-color')).value.toUpperCase(), '#0E7490', 'the colour of the target');
  await sheet.submit('#cal-import-form');
  await sheet.says('#cal-import-error', await sheet.t('settings.calendarImport.errorNoSource'));
  assert.deepEqual(sheet.takeWrites(), []);
  await sheet.choose('#cal-import-calendar', '2');
  assert.equal((await sheet.see('#cal-import-color')).value.toUpperCase(), '#B91C1C');
  await sheet.fill('#cal-import-url', 'https://x.test/a.ics');
  sheet.answer('POST /calendar/import', { data: { imported: 3, skipped: 0 } });
  await sheet.submit('#cal-import-form');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.calendarImport.success', { count: 3 })]);
  const [{ body }] = sheet.takeWrites();
  assert.deepEqual([body.url, body.local_calendar_id], ['https://x.test/a.ics', 2]);

  assert.equal((await sheet.see('#cal-import-new-calendar-name')).shown, false);
  await sheet.choose('#cal-import-calendar', '__new');
  assert.equal((await sheet.see('#cal-import-new-calendar-name')).shown, true);
  await sheet.page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['BEGIN:VCALENDAR'], 'a.ics', { type: 'text/calendar' }));
    const input = /** @type {HTMLInputElement} */ (document.querySelector('#cal-import-file'));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await sheet.submit('#cal-import-form');
  await sheet.says('#cal-import-error', await sheet.t('settings.calendarImport.errorNoCalendarName'));
  await sheet.fill('#cal-import-new-calendar-name', 'Verein');
  sheet.answer('POST /calendar/calendars', { data: { id: 12 } });
  sheet.answer('DELETE /calendar/calendars/12', { ok: true });
  sheet.answer('POST /calendar/import', refusal(undefined, 400), 400);
  await sheet.submit('#cal-import-form');
  const writes = await sheet.writes(3);
  assert.deepEqual(writes.map(({ method, path }) => `${method} ${path}`), ['POST /calendar/calendars', 'POST /calendar/import', 'DELETE /calendar/calendars/12']);
  assert.deepEqual([writes[0].body.name, writes[1].body.ics, writes[1].body.local_calendar_id], ['Verein', 'BEGIN:VCALENDAR', 12]);
  await sheet.until('the form says why', () => document.querySelector('#cal-import-error')?.checkVisibility());
});

// ------------------------------------------------------------------ feeds

const FEED = 'https://x.test/feed/calendar/token.ics';

test('a feed is one switch until it is on; switching it off and a new address ask first (R14)', async () => {
  sheet.answer('GET /calendar/feed', { data: null });
  await open(CALENDAR);
  const HOST = '#settings-section-personal-feeds';
  assert.equal(await sheet.page.$$eval(`${HOST} :is(input, button, a)`, (all) => all.length), 1);
  const name = await sheet.t('settings.feedExportTitle');
  const toggle = `${HOST} [role="switch"]`;
  assert.ok(await sheet.page.$eval(toggle, (el, text) => el.closest('label')?.textContent?.includes(text), name));
  sheet.answer('POST /calendar/feed/regenerate', refusal(undefined, 500), 500);
  await sheet.click(toggle);
  await failedToast();
  assert.equal((await sheet.see(toggle)).checked, false);
  sheet.answer('POST /calendar/feed/regenerate', { data: { url: FEED } });
  sheet.answer('GET /calendar/feed', { data: { url: FEED, showAssignees: false, includeBirthdays: true } });
  await sheet.click(toggle);
  assert.deepEqual(await sheet.toast(), ['success', name]);
  await sheet.until('the address stands', () => document.querySelector('#calendar-feed-url'));
  assert.equal((await sheet.see('#calendar-feed-url')).value, FEED);
  assert.ok(await sheet.see(`${HOST} a[href="${FEED.replace('https:', 'webcal:')}"]`));
  assert.equal(await sheet.see(`${HOST} .btn--primary`), null);

  sheet.takeWrites();
  const regenerate = await sheet.t('settings.feedExportRegenerate');
  await sheet.click(`${HOST} button`, regenerate);
  assert.ok((await sheet.answerQuestion(false)).includes(await sheet.t('settings.feedExportRegenerateConfirmDetail')));
  await sheet.click(toggle);
  assert.ok((await sheet.answerQuestion(false)).includes(await sheet.t('settings.feedExportDisableConfirmDetail')));
  assert.equal((await sheet.see(toggle)).checked, true);
  assert.deepEqual(sheet.takeWrites(), []);
  sheet.answer('DELETE /calendar/feed', { ok: true });
  sheet.answer('GET /calendar/feed', { data: null });
  await sheet.click(toggle);
  await sheet.answerQuestion(true);
  await sheet.until('the address goes', () => !document.querySelector('#calendar-feed-url'));
  assert.deepEqual(sheet.takeWrites().map(({ method, path }) => `${method} ${path}`), ['DELETE /calendar/feed']);
});

test('the extras of the calendar feed save one by one and go back on a failure', async () => {
  sheet.answer('GET /calendar/feed', { data: { url: FEED, showAssignees: false } });
  await open(CALENDAR);
  const state = async () => [(await sheet.see('#feed-show-assignees')).checked, (await sheet.see('#feed-include-birthdays')).checked];
  assert.deepEqual(await state(), [false, true], 'birthdays are in unless taken out');
  sheet.answer('PUT /calendar/feed', { data: {} });
  await sheet.click('#feed-include-birthdays');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.feedExportSaved')]);
  await sheet.click('#feed-show-assignees');
  await sheet.toast();
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ includeBirthdays: false }, { showAssignees: true }]);
  sheet.answer('PUT /calendar/feed', refusal(undefined, 500), 500);
  for (const id of ['#feed-include-birthdays', '#feed-show-assignees']) {
    await sheet.click(id);
    await failedToast();
    assert.equal((await sheet.see(id)).disabled, false);
  }
  assert.deepEqual(await state(), [true, false], 'both as saved');
});

test('every other feed stands on the sheet of its module, with its own address and words', async () => {
  const feeds = /** @type {const} */ ([
    ['birthdays', '/birthdays/feed', 'calendar', 'birthdayFeed'], ['schedule', '/schedule/feed', 'schedule', 'scheduleFeed'],
    ['cycle', '/health/cycle/feed', 'health', 'cycleFeed'], ['inventory', '/inventory/deadlines-feed', 'inventory', 'inventoryFeed'],
    ['waste', '/waste/feed', 'waste', 'wasteFeed'],
  ]);
  sheet.answer('GET /waste/types', { data: [{ id: 1, name: 'Papier <b>', color: '#111111' }, { id: 2, name: 'Glas', color: null }] });
  for (const [part, path, module, key] of feeds) {
    sheet.answer(`GET ${path}`, { data: { url: `https://x.test/${part}.ics`, type_ids: null } });
    await open(`/settings/modules/${module}`);
    assert.equal((await sheet.see(`#${part}-feed-url`)).value, `https://x.test/${part}.ics`, part);
    assert.deepEqual(await sheet.described(`#${part}-feed-url`), [await sheet.t(`settings.${key}Hint`)], part);
    assert.ok((await sheet.see(`#settings-section-feed-${part}`)).text.includes(await sheet.t(`settings.${key}Title`)), part);
  }
  // Still on the waste sheet: all types is the same as no choice.
  const types = '#waste-feed-types [role="switch"]';
  assert.ok((await sheet.see('#waste-feed-types')).text.includes('Papier <b>'));
  sheet.answer('PUT /waste/feed/types', { data: {} });
  await sheet.click(types);
  await sheet.toast();
  await sheet.click(types);
  await sheet.toast();
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ type_ids: [2] }, { type_ids: null }]);
});

test('a feed that cannot be copied is selected instead, and one that does not load says so', async () => {
  sheet.answer('GET /calendar/feed', { data: { url: FEED } });
  await open(CALENDAR);
  const copy = await sheet.t('settings.feedExportCopy');
  const press = () => sheet.click('#settings-section-personal-feeds button', copy);
  await sheet.page.evaluate(() => {
    const win = /** @type {any} */ (window);
    win.__copied = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (/** @type {string} */ text) => { if (win.__copied.length) throw new Error('no'); win.__copied.push(text); },
    } });
  });
  await press();
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.feedExportCopied')]);
  assert.deepEqual(await sheet.page.evaluate(() => /** @type {any} */ (window).__copied), [FEED]);
  await press();
  assert.equal((await sheet.toast())[0], 'danger');
  assert.deepEqual(await sheet.page.evaluate(() => {
    const field = /** @type {HTMLInputElement} */ (document.activeElement);
    return [field.id, field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)];
  }), ['calendar-feed-url', FEED]);
  sheet.answer('GET /calendar/feed', refusal(undefined, 500), 500);
  await open(CALENDAR);
  const line = await sheet.see('#settings-section-personal-feeds');
  assert.ok(line.text && !line.text.includes('SERVER TEXT'), line.text);
  assert.equal(await sheet.see('#settings-section-personal-feeds [role="switch"]'), null, 'no switch that claims a state');
});

// ------------------------------------------------------------------ tasks

const TASKS = '/settings/modules/tasks';
const LIST = { accountId: 3, accountName: 'Nextcloud', listUrl: 'https://dav/l', listName: 'Einkauf <b>' };

test('new tasks take their visibility, their lock and their list from here, each saved on choosing', async () => {
  sheet.answer('GET /tasks/sync-targets', { data: { caldav: [LIST] } });
  await open(TASKS, { tasks_default_visibility: 'assignees', tasks_default_locked: true, tasks_default_target: 'caldav:9:gone' });
  const state = async () => [(await sheet.see('#tasks-default-visibility')).value, (await sheet.see('#tasks-default-locked')).checked, (await sheet.see('#tasks-default-target')).value];
  assert.deepEqual(await state(), ['assignees', true, 'caldav:9:gone']);
  assert.equal((await sheet.see('#tasks-default-target')).option, await sheet.t('settings.tasksDefaultTargetUnavailable'));
  const own = await sheet.page.$eval('#tasks-default-target optgroup option', (o) => [/** @type {HTMLOptionElement} */ (o).value, o.textContent, /** @type {HTMLOptGroupElement} */ (o.parentElement).label]);
  assert.deepEqual(own.slice(1), ['Einkauf <b>', 'Nextcloud']);
  savesAs();
  await sheet.choose('#tasks-default-visibility', 'private');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.tasksDefaultsSaved')]);
  await sheet.click('#tasks-default-locked');
  await sheet.toast();
  await sheet.choose('#tasks-default-target', own[0] ?? '');
  await sheet.toast();
  assert.deepEqual(saved(), [{ tasks_default_visibility: 'private' }, { tasks_default_locked: false }, { tasks_default_target: own[0] }]);
  sheet.answer('PUT /preferences', refusal(undefined, 500), 500);
  await sheet.choose('#tasks-default-visibility', 'all');
  await failedToast();
  await sheet.click('#tasks-default-locked');
  await failedToast();
  await sheet.choose('#tasks-default-target', 'caldav:9:gone');
  await failedToast();
  assert.deepEqual(await state(), ['private', false, own[0]], 'each back to what is saved');
  for (const id of ['#tasks-default-visibility', '#tasks-default-locked', '#tasks-default-target']) assert.equal((await sheet.see(id)).disabled, false, id);
});

test('without a list the sheet says so; the way to the reminder sync is for admins, under its own name (#1524)', async () => {
  sheet.answer('GET /tasks/sync-targets', { data: { caldav: [] } });
  await open(TASKS);
  assert.ok((await sheet.see('#settings-section-personal-tasks')).text.includes(await sheet.t('settings.tasksDefaultTargetEmpty')));
  assert.equal(await sheet.see('#tasks-sync-reminders-link'), null);
  await open(TASKS, {}, 'admin');
  const link = await sheet.see('#tasks-sync-reminders-link');
  assert.deepEqual([link.text, link.attrs.href], [await sheet.t('settings.pageSyncReminders'), '/settings/modules/tasks?section=sync-reminders']);
  await sheet.click('#tasks-sync-reminders-link');
  assert.deepEqual((await sheet.navigated()).map(([path]) => path), ['/settings/modules/tasks?section=sync-reminders']);
});

test('lists that do not load take only their own row: the rest stands, and a retry brings it with the focus', async () => {
  sheet.expectError(/Reminder lists for tasks failed to load/);
  sheet.answer('GET /tasks/sync-targets', refusal(undefined, 500), 500);
  await open(TASKS);
  const HOST = '#settings-section-personal-tasks';
  assert.ok(await sheet.see('#tasks-default-visibility'));
  const text = (await sheet.see(HOST)).text;
  assert.ok(text.includes(await sheet.t('settings.tasksDefaultTargetLoadError')));
  assert.ok(!text.includes(await sheet.t('settings.tasksDefaultTargetEmpty')), 'no answer is not an empty one');
  sheet.answer('GET /tasks/sync-targets', { data: { caldav: [LIST] } });
  await sheet.click(`${HOST} .settings-retry-state__button`);
  await sheet.until('the row stands with the focus', () => document.activeElement?.id === 'tasks-default-target');
  assert.equal(await sheet.see(`${HOST} .settings-retry-state__button`), null);
});

test('who only reads tasks is asked for no list: no field, no empty state, no error, saved target or not (#3434)', async () => {
  sheet.answer('GET /tasks/sync-targets', { data: { caldav: [LIST] } });
  await open(TASKS);
  const asked = () => sheet.takeRequests().filter(({ path }) => path === '/tasks/sync-targets').length;
  assert.ok(await sheet.see('#tasks-default-target'), 'with write access the field stands');
  assert.equal(asked(), 1);
  await sheet.page.evaluate(`import('/permissions.js').then(({ setPermissions }) => {
    setPermissions({ admin: false, modules: { tasks: 'read' }, widgets: {}, capabilities: {} });
  })`);
  try {
    for (const preferences of [{}, { tasks_default_target: 'caldav:3|https://dav/l' }]) {
      await open(TASKS, preferences);
      const { text } = await sheet.see('#settings-section-personal-tasks');
      assert.ok(text.includes(await sheet.t('settings.tasksDefaultsTitle')));
      assert.equal(await sheet.see('#tasks-default-target'), null);
      for (const key of ['settings.tasksDefaultTargetEmpty', 'settings.tasksDefaultTargetLoadError']) assert.ok(!text.includes(await sheet.t(key)), key);
      assert.equal(asked(), 0, 'the server would refuse it');
    }
  } finally {
    await sheet.page.evaluate(`import('/api.js').then(({ auth }) => auth.me()).then(() => true)`);
  }
});

// ------------------------------------------------------------------ health

const HEALTH = '/settings/modules/health';

test('the cycle is mine to show unless the household has it off; its own settings are one step away (R21 D7)', async () => {
  await open(HEALTH);
  const link = await sheet.see('#health-cycle-settings-link');
  assert.deepEqual([link.text, link.attrs.href, link.shown], [await sheet.t('health.cycle.settings.title'), '/health/cycle?open=settings', true]);
  await sheet.click('#health-cycle-settings-link');
  assert.deepEqual((await sheet.navigated()).map(([path]) => path), ['/health/cycle?open=settings']);
  savesAs();
  await sheet.click('#health-cycle-personal');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.healthCyclePersonalSaved')]);
  assert.equal((await sheet.see('#health-cycle-settings')).shown, false);
  await sheet.click('#health-prevention-notify-caregivers');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.healthPreventionNotifyCaregiversSaved')]);
  assert.deepEqual(saved(), [{ health_cycle_enabled_user: false }, { health_prevention_notify_caregivers: true }]);
  sheet.answer('PUT /preferences', refusal(undefined, 500), 500);
  for (const [id, on] of /** @type {Array<[string, boolean]>} */ ([['#health-cycle-personal', false], ['#health-prevention-notify-caregivers', true]])) {
    await sheet.click(id);
    await failedToast();
    assert.equal((await sheet.see(id)).checked, on);
  }
  await open(HEALTH, { health_cycle_enabled: false });
  assert.equal((await sheet.see('#health-cycle-personal')).disabled, true);
  assert.ok((await sheet.see('#settings-section-personal-health')).text.includes(await sheet.t('settings.healthCyclePersonalHouseholdOff')));
  assert.equal((await sheet.see('#health-cycle-settings')).shown, false);
});

test('every area the server knows has its row; a choice saves, offers the older entries and goes back on a failure', async () => {
  const server = readFileSync(new URL('../server/routes/health/visibility-defaults.js', import.meta.url), 'utf8');
  const areas = [...(server.match(/const FLAT_SCOPES = Object\.freeze\(\{([\s\S]*?)\}\);/)?.[1] ?? '').matchAll(/^\s*(\w+):/gm)].map((m) => m[1]);
  assert.ok(areas.length >= 6);
  sheet.answer('GET /health/visibility-defaults', { data: { defaults: { labs: 'family' } } });
  await open(HEALTH);
  const rows = await sheet.page.$$eval('#settings-section-personal-health select[data-scope]', (all) => all.map((el) => /** @type {HTMLElement} */ (el).dataset.scope));
  assert.deepEqual(areas.filter((area) => !rows.includes(area)), []);
  assert.ok(rows.some((scope) => scope?.startsWith('vital:')));
  assert.deepEqual([(await sheet.see('#hv-labs')).value, (await sheet.see('#hv-meds')).value], ['family', 'private']);
  assert.equal(await sheet.see('#health-caregivers-link'), null);

  sheet.answer('PUT /health/visibility-defaults', { data: {} });
  await sheet.choose('#hv-meds', 'family');
  const area = await sheet.page.$eval('label[for="hv-meds"]', (el) => el.textContent?.trim());
  await sheet.says('#hv-apply-text', await sheet.t('settings.healthVisibilityApplyHint', { area }));
  sheet.answer('PATCH /health/visibility-defaults/apply', { data: { updated: 3 } });
  await sheet.click('#hv-apply-btn');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.healthVisibilityApplied', { count: 3 })]);
  assert.equal((await sheet.see('#hv-apply')).shown, false);
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ defaults: { meds: 'family' } }, { scope: 'meds', visibility: 'family' }]);

  // What a failure goes back to is what is saved by now, not what the sheet opened with.
  await sheet.choose('#hv-labs', 'private');
  await sheet.until('the offer stands again', () => document.querySelector('#hv-apply')?.checkVisibility());
  sheet.answer('PUT /health/visibility-defaults', refusal(undefined, 500), 500);
  for (const [id, wish, back] of [['#hv-meds', 'private', 'family'], ['#hv-labs', 'family', 'private']]) {
    await sheet.choose(id, wish);
    await failedToast();
    const field = await sheet.see(id);
    assert.deepEqual([field.value, field.disabled], [back, false], `${id} shows what is saved`);
    assert.equal((await sheet.see('#hv-apply')).shown, false, 'no offer for a choice that did not take');
  }
  await open(HEALTH, {}, 'admin');
  assert.equal((await sheet.see('#health-caregivers-link')).attrs.href, '/settings/admin/family');
});

// ------------------------------------------------------------------ schedule

const SCHEDULE = '/settings/modules/schedule';

test('reminder and overtime of my shifts: each switch opens its value, both save as mine', async () => {
  sheet.answer('GET /schedule/preferences', { data: { reminderOffsetMinutes: null, weeklyHours: null, overtimeEnabled: false } });
  await open(SCHEDULE);
  const state = async () => [(await sheet.see('#schedule-reminder-toggle')).checked, (await sheet.see('#schedule-reminder-offset')).disabled,
    (await sheet.see('#schedule-overtime-toggle')).checked, (await sheet.see('#schedule-weekly-hours')).disabled, (await sheet.see('#schedule-weekly-hours')).value];
  assert.deepEqual(await state(), [false, true, false, true, '40']);
  assert.equal((await sheet.see('#schedule-reminder-toggle')).disabled, false, 'also for a member who may only read the plan (S-12)');
  for (const id of ['schedule-reminder-offset', 'schedule-weekly-hours']) assert.ok((await sheet.see(`label[for="${id}"]`)).text, id);
  const set = (/** @type {object} */ data) => sheet.answer('PUT /schedule/preferences', { data });
  set({ reminderOffsetMinutes: 15 });
  await sheet.click('#schedule-reminder-toggle');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('schedule.settingsSaved')]);
  set({ reminderOffsetMinutes: 30 });
  await sheet.choose('#schedule-reminder-offset', '30');
  await sheet.toast();
  set({ overtimeEnabled: true });
  await sheet.click('#schedule-overtime-toggle');
  await sheet.toast();
  set({ weeklyHours: 168 });
  await sheet.fill('#schedule-weekly-hours', '500');
  await sheet.toast();
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ reminderOffsetMinutes: 15 }, { reminderOffsetMinutes: 30 }, { overtimeEnabled: true }, { weeklyHours: 168 }]);
  assert.deepEqual(await state(), [true, false, true, false, '168']);

  sheet.answer('PUT /schedule/preferences', refusal(undefined, 500), 500);
  await sheet.click('#schedule-reminder-toggle');
  await failedToast();
  await sheet.choose('#schedule-reminder-offset', '15');
  await failedToast();
  await sheet.click('#schedule-overtime-toggle');
  await failedToast();
  await sheet.fill('#schedule-weekly-hours', '20');
  await failedToast();
  assert.deepEqual(await state(), [true, false, true, false, '168'], 'each back to what is saved');
  assert.equal((await sheet.see('#schedule-reminder-offset')).value, '30');
});

test('a lead time of one\'s own is asked for, kept as an option, and dropped when cancelled', async () => {
  sheet.answer('GET /schedule/preferences', { data: { reminderOffsetMinutes: 30 } });
  await open(SCHEDULE);
  sheet.answer('PUT /schedule/preferences', { data: { reminderOffsetMinutes: 77 } });
  const ask = async (/** @type {string | null} */ minutes) => {
    await sheet.choose('#schedule-reminder-offset', 'custom');
    await sheet.until('the question opens', () => document.querySelector('dialog[open] input'));
    if (minutes === null) await sheet.page.keyboard.press('Escape');
    else {
      await sheet.fill('dialog[open] input', minutes);
      await sheet.until('the question closes', () => {
        const button = /** @type {HTMLElement | null} */ (document.querySelector('dialog[open] form [type="submit"], dialog[open] .btn--primary'));
        button?.click();
        return !button;
      });
    }
    await sheet.until('no dialog is left', () => !document.querySelector('dialog[open]'));
  };
  await ask('77');
  await sheet.toast();
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ reminderOffsetMinutes: 77 }]);
  assert.equal((await sheet.see('#schedule-reminder-offset')).value, '77');
  await ask(null);
  assert.equal((await sheet.see('#schedule-reminder-offset')).value, '77');
  assert.deepEqual(sheet.takeWrites(), []);
});

// ------------------------------------------------------------------ weather

const BERLIN = { lat: '52.52', lon: '13.4', city: 'Berlin', units: 'metric', auto_locate: false };
const NOWHERE = { lat: null, lon: null, city: null, units: null, auto_locate: null };
const HOUSEHOLD_WEATHER = { path: '/settings/admin/integrations', scope: 'weather', role: 'admin' };
const PERSONAL_WEATHER = { path: '/settings/personal/weather', scope: 'pweather', role: 'member' };

for (const { path, scope, role } of [HOUSEHOLD_WEATHER, PERSONAL_WEATHER]) {
  const FORM = `#${scope}-form`;
  const place = `#${scope}-place`;

  test(`weather (${scope}): what is missing or wrong is said where it can be put right`, async () => {
    await open(path, {}, role);
    assert.equal((await sheet.see(`#${scope}-lat`)).shown, false, 'latitude and longitude stand folded away');
    await sheet.submit(FORM);
    assert.equal(await sheet.fieldError(place), await sheet.t('settings.weatherPlaceRequired'));
    assert.equal((await sheet.see(`${FORM}-error`)).shown, false);
    for (const [lat, lon] of [['91', '13'], ['52', '181'], ['', '13'], ['-91', '13']]) {
      await sheet.fill(`#${scope}-lat`, lat);
      await sheet.fill(`#${scope}-lon`, lon);
      await sheet.submit(FORM);
      await sheet.says(`${FORM}-error`, await sheet.t('settings.weatherCoordsInvalid'));
    }
    assert.equal((await sheet.see(`#${scope}-lat`)).shown, true, 'the fields the sentence speaks of have unfolded');
    assert.equal((await sheet.see(`#${scope}-manual-trigger`)).attrs['aria-expanded'], 'true');
    assert.deepEqual(sheet.takeWrites(), []);
    await sheet.click(`#${scope}-manual-trigger`);
    assert.equal((await sheet.see(`#${scope}-lat`)).shown, false);
  });

  test(`weather (${scope}): a place is searched, picked and saved`, async () => {
    await open(path, {}, role);
    await sheet.fill(place, 'B');
    await sheet.click(`${place}-btn`);
    assert.equal(await sheet.fieldError(place), await sheet.t('settings.weatherPlaceTooShort'));
    assert.deepEqual(sheet.takeRequests().filter(({ path: p }) => p.startsWith('/weather/geocode')), []);
    sheet.answer('GET /weather/geocode', { data: [
      { name: 'Berlin', admin1: 'Berlin', country: 'Deutschland', latitude: 52.52437, longitude: 13.41053 },
      { name: 'Berlin', admin1: 'Maryland', country: 'USA', latitude: 38.32, longitude: -75.21 },
    ] });
    await sheet.fill(place, 'Berlin');
    await sheet.page.focus(place);
    await sheet.page.keyboard.press('Enter');
    await sheet.until('the places stand', (sel) => document.querySelectorAll(`${sel}-results button`).length === 2, place);
    const [ask] = sheet.takeRequests().filter(({ path: p }) => p.startsWith('/weather/geocode'));
    assert.deepEqual(Object.fromEntries(new URLSearchParams(ask.path.split('?')[1])), { name: 'Berlin', lang: 'de' });
    assert.deepEqual(sheet.takeWrites(), [], 'Enter in the search does not send the form');
    await sheet.click(`${place}-results button`);
    assert.equal((await sheet.see(`${place}-results`)).shown, false);
    await sheet.says(`${place}-current`, await sheet.t('settings.weatherPlaceCurrent', { place: 'Berlin (52.52, 13.41)' }));
    sheet.answer('PUT /preferences', refusal(undefined, 500), 500);
    await sheet.submit(FORM);
    await sheet.until('the form says why', (sel) => document.querySelector(sel)?.checkVisibility(), `${FORM}-error`);
    assert.ok(!(await sheet.see(`${FORM}-error`)).text.includes('SERVER TEXT'));
    sheet.takeWrites();
    savesAs();
    await sheet.choose(`#${scope}-units`, 'imperial');
    await sheet.submit(FORM);
    assert.deepEqual(await sheet.toast(), ['success', await sheet.t(scope === 'weather' ? 'settings.weatherSaved' : 'settings.personalWeatherSaved')]);
    const at = { lat: '52.5244', lon: '13.4105', city: 'Berlin', units: 'imperial', auto_locate: false };
    assert.deepEqual(saved(), [scope === 'weather'
      ? { weather_lat: at.lat, weather_lon: at.lon, weather_city: at.city, weather_units: at.units, weather_provider: 'open-meteo', weather_auto_locate: false }
      : { weather_user: at }]);
  });

  test(`weather (${scope}): this device's own place, and why it is not to be had (#1909)`, async () => {
    await open(path, { weather_provider: 'open-meteo' }, role);
    await sheet.page.evaluate(() => {
      const win = /** @type {any} */ (window);
      win.__position = { coords: { latitude: 48.137154, longitude: 11.576124 } };
      Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
        getCurrentPosition: (/** @type {Function} */ ok, /** @type {Function} */ no) => { if (win.__position.coords) ok(win.__position); else no(win.__position); },
      } });
    });
    try {
      await sheet.click(`#${scope}-locate-btn`);
      assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.weatherLocateSuccess')]);
      await sheet.says(`${place}-current`, await sheet.t('settings.weatherPlaceCurrent', { place: '48.14, 11.58' }));
      for (const [code, key] of /** @type {Array<[number, string]>} */ ([[1, 'settings.weatherLocateDenied'], [3, 'settings.weatherLocateFailed']])) {
        await sheet.page.evaluate((c) => { /** @type {any} */ (window).__position = { code: c, message: 'RAW' }; }, code);
        await sheet.click(`#${scope}-locate-btn`);
        assert.deepEqual(await sheet.toast(), ['danger', await sheet.t(key)]);
        assert.equal((await sheet.see(`#${scope}-locate-btn`)).disabled, false);
      }
    } finally {
      await sheet.page.evaluate(() => { delete /** @type {any} */ (navigator).geolocation; });
    }
  });
}

test('the household sheet names the weather source that holds, also one from the server\'s environment', async () => {
  const { path } = HOUSEHOLD_WEATHER;
  const text = async () => (await sheet.see('#settings-section-admin-weather')).text;
  await open(path, { weather_provider: null, weather_source: { source: 'env', provider: 'open-meteo', ...BERLIN } }, 'admin');
  assert.ok((await text()).includes(await sheet.t('settings.weatherProviderOpenMeteoEnv')));
  assert.ok((await text()).includes('Berlin (52.52, 13.4)'));
  assert.equal((await sheet.see('#weather-env-hint')).text, await sheet.t('settings.weatherEnvHint', { vars: 'WEATHER_*' }));
  assert.equal(await sheet.see('#weather-remove-btn'), null, 'the environment is not to be removed here');
  await open(path, { weather_source: { source: 'env', provider: 'openweathermap', ...NOWHERE, city: 'Hamburg <b>' } }, 'admin');
  assert.ok((await text()).includes(await sheet.t('settings.weatherProviderOwm')) && (await text()).includes('Hamburg <b>'));
  assert.equal((await sheet.see('#weather-env-hint')).text, await sheet.t('settings.weatherEnvHint', { vars: 'OPENWEATHER_*' }));
  await open(path, { weather_source: { source: 'none', provider: null } }, 'admin');
  assert.ok((await text()).includes(await sheet.t('settings.weatherProviderNone')));
  assert.equal(await sheet.see('#weather-remove-btn'), null);
  assert.equal((await sheet.see('#weather-personal-link')).attrs.href, '/settings/personal/weather');
  assert.ok((await sheet.see('#weather-personal')).text.includes(await sheet.t('settings.householdWeatherOverrideHint')));

  const stored = { weather_provider: null, weather_lat: '48.14', weather_lon: '11.58', weather_source: { source: 'db', provider: 'open-meteo', ...BERLIN } };
  await open(path, stored, 'admin');
  assert.ok((await text()).includes(await sheet.t('settings.weatherProviderOpenMeteo')));
  assert.equal(await sheet.see('#weather-env-hint'), null);
  assert.equal((await sheet.see('#weather-lat')).shown, true, 'a place without a name shows its coordinates');
  savesAs();
  sheet.answer('GET /preferences', { data: { ...PREFERENCES, weather_source: { source: 'env', provider: 'open-meteo', ...BERLIN } } });
  await sheet.click('#weather-remove-btn');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.weatherRemovedEnv')], 'the environment takes over again');
  assert.deepEqual(saved(), [{ weather_provider: null, weather_lat: null, weather_lon: null, weather_city: '' }]);
  await sheet.until('the sheet follows', () => document.querySelector('#weather-env-hint'));
});

test('my own weather place stands above the household\'s until I give it up', async () => {
  const { path } = PERSONAL_WEATHER;
  const status = () => sheet.page.$eval('#settings-section-personal-weather .settings-sync-info__status', (el) => el.textContent?.trim());
  await open(path, { weather_user: NOWHERE });
  assert.equal(await status(), await sheet.t('settings.personalWeatherSourceHousehold'));
  assert.deepEqual([await sheet.see('#pweather-reset-btn'), await sheet.see('#pweather-household-link')], [null, null]);
  assert.equal((await sheet.see('#pweather-auto-locate')).disabled, true, 'without Open-Meteo there is nothing to locate for');
  await open(path, { weather_user: BERLIN }, 'admin');
  assert.equal(await status(), await sheet.t('settings.personalWeatherSourceUser'));
  assert.equal((await sheet.see('#pweather-household-link')).attrs.href, '/settings/admin/integrations?section=admin-weather');
  assert.equal((await sheet.see('#pweather-auto-locate')).disabled, false);
  savesAs();
  sheet.answer('GET /preferences', { data: { ...PREFERENCES, weather_user: NOWHERE } });
  await sheet.click('#pweather-reset-btn');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.personalWeatherReset')]);
  assert.deepEqual(saved(), [{ weather_user: NOWHERE }]);
  await sheet.until('the sheet follows', () => !document.querySelector('#pweather-reset-btn'));
});

test('places of one name are told apart, and a search that finds nothing or fails says which', async () => {
  await open(PERSONAL_WEATHER.path);
  const twin = { name: 'Neustadt', admin1: 'Hessen', country: 'Deutschland' };
  sheet.answer('GET /weather/geocode', { data: [
    { ...twin, admin2: 'Marburg', latitude: 50.85, longitude: 9.11 }, { ...twin, admin2: 'Odenwald', latitude: 49.81, longitude: 9.05 },
    { name: 'Neustadt', admin1: 'Bayern', admin2: 'Coburg', country: 'Deutschland', latitude: 50.3, longitude: 11.1 },
  ] });
  const search = async (/** @type {string} */ name) => { await sheet.fill('#pweather-place', name); await sheet.click('#pweather-place-btn'); };
  await search('Neustadt');
  await sheet.until('the places stand', () => document.querySelectorAll('#pweather-place-results button').length === 3);
  assert.deepEqual(await sheet.page.$$eval('#pweather-place-results .weather-place__meta', (all) => all.map((el) => el.textContent)),
    ['Marburg, Hessen, Deutschland', 'Odenwald, Hessen, Deutschland', 'Bayern, Deutschland']);
  for (const [answer, status, key] of /** @type {Array<[object, number, string]>} */ ([
    [{ data: [] }, 200, 'settings.weatherPlaceNotFound'], [{ data: null, reason: 'geocoder_down' }, 200, 'settings.weatherPlaceUnavailable'],
    [refusal(undefined, 502), 502, 'settings.weatherPlaceUnavailable'],
  ])) {
    sheet.answer('GET /weather/geocode', answer, status);
    await search('Xyz');
    await sheet.until('the field is marked', () => document.querySelector('#pweather-place')?.getAttribute('aria-invalid') === 'true');
    assert.equal(await sheet.fieldError('#pweather-place'), await sheet.t(key));
    assert.equal((await sheet.see('#pweather-place-results')).shown, false);
  }
  // An answer that was overtaken by a search too short to ask brings no places back.
  sheet.answer('GET /weather/geocode', { data: [{ ...twin, latitude: 1, longitude: 2 }] });
  await sheet.hold('/weather/geocode');
  await search('Neustadt');
  await sheet.fill('#pweather-place', 'N'); // the button waits for the first search, Enter does not
  await sheet.page.focus('#pweather-place');
  await sheet.page.keyboard.press('Enter');
  await sheet.release();
  await sheet.page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 200); }));
  assert.equal((await sheet.see('#pweather-place-results')).shown, false);
  assert.equal(await sheet.fieldError('#pweather-place'), await sheet.t('settings.weatherPlaceTooShort'));
});

test('a place is asked for without the blanks around its name, in the language the app speaks', async () => {
  await open(PERSONAL_WEATHER.path);
  const speak = (/** @type {string} */ locale) => sheet.page.evaluate(async (l, path) => { await (await import(path)).setLocale(l); }, locale, '/i18n.js');
  sheet.answer('GET /weather/geocode', { data: [{ name: 'Köln', admin1: 'NRW', country: 'Deutschland', latitude: 50.94, longitude: 6.96 }] });
  try {
    for (const locale of ['fr', 'de']) {
      await speak(locale);
      sheet.takeRequests();
      await sheet.fill('#pweather-place', '  Köln ');
      await sheet.click('#pweather-place-btn');
      await sheet.until('the place stands', () => document.querySelector('#pweather-place-results')?.checkVisibility() && !document.querySelector('#pweather-place-btn:disabled'));
      const asked = sheet.takeRequests().filter(({ path }) => path.startsWith('/weather/geocode'));
      assert.deepEqual(asked.map(({ path }) => Object.fromEntries(new URLSearchParams(path.split('?')[1]))), [{ name: 'Köln', lang: locale }]);
    }
  } finally {
    await speak('de');
  }
});

// ------------------------------------------------------------------ rows

test('every field of these sheets is a row of a group, none stands under its label', async () => {
  sheet.answer('GET /tasks/sync-targets', { data: { caldav: [LIST] } });
  sheet.answer('GET /schedule/preferences', { data: { reminderOffsetMinutes: 30, weeklyHours: 38, overtimeEnabled: true } });
  sheet.answer('GET /calendar/subscriptions', { data: [] });
  sheet.answer('GET /calendar/calendars', { data: [{ id: 1, name: 'Familie', color: '#0E7490', is_default: true }] });
  for (const [path, section, least] of /** @type {Array<[string, string, number]>} */ ([
    [TASKS, 'personal-tasks', 3], [SCHEDULE, 'personal-schedule', 4], [CALENDAR, 'personal-calendar-subscriptions', 4],
    [HOUSEHOLD_WEATHER.path, 'admin-weather', 6], [PERSONAL_WEATHER.path, 'personal-weather', 6],
  ])) {
    await open(path, {}, 'admin');
    const fields = await sheet.page.$$eval(`#settings-section-${section} :is(input:not([type="radio"], [type="hidden"]), select)`, (all) => all
      .map((el) => ({ id: el.id, row: Boolean(el.closest('.row-carrier.settings-group > .settings-setting-row')) })));
    assert.ok(fields.length >= least, `${section}: ${JSON.stringify(fields)}`);
    assert.deepEqual(fields.filter(({ row }) => !row), [], section);
  }
});

// ------------------------------------------------------------------ notifications: push

const NOTIFICATIONS = '/settings/personal/notifications';

/**
 * Puts a stand-in for service worker, push and permission into the page. `ready: false`:
 * the service worker comes only with `__swReady()`.
 * @param {{ subscribed?: boolean, permission?: string, ready?: boolean }} [given]
 */
async function givePush({ subscribed = false, permission = 'granted', ready = true } = {}) {
  await sheet.page.evaluate((given) => {
    const win = /** @type {any} */ (window);
    const sub = { endpoint: 'https://push.test/1', options: {}, toJSON: () => ({ endpoint: 'https://push.test/1' }), unsubscribe: async () => { current = null; } };
    /** @type {typeof sub | null} */
    let current = given.subscribed ? sub : null;
    const registration = { pushManager: { getSubscription: async () => current, subscribe: async () => { current = sub; return sub; } } };
    const waiting = given.ready ? Promise.resolve(registration) : new Promise((resolve) => { win.__swReady = () => resolve(registration); });
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: waiting, controller: null, addEventListener() {}, removeEventListener() {} } });
    Object.defineProperty(window, 'Notification', { configurable: true, writable: true, value: { permission: given.permission, requestPermission: async () => given.permission } });
  }, { subscribed, permission, ready });
}

/**
 * Back to a browser that can push and is not subscribed. The whole suite runs with it: without
 * a service worker the notifications would wait three seconds for one at every draw.
 */
async function resetPush() {
  await sheet.page.evaluate(() => { for (const key of ['platform', 'maxTouchPoints']) delete /** @type {any} */ (navigator)[key]; });
  await givePush();
}

/** Switch and test button: `[on, usable, test usable]`. */
const pushState = async () => {
  const toggle = await sheet.see('#push-toggle');
  return [toggle.checked, !toggle.disabled, !(await sheet.see('#push-test-btn')).disabled];
};

test('push is a switch for this device; the line says what holds', async () => {
  try {
    await givePush();
    await open(NOTIFICATIONS);
    await sheet.says('#push-status', await sheet.t('settings.pushDisabled'));
    assert.deepEqual(await pushState(), [false, true, false]);
    assert.ok((await sheet.described('#push-toggle')).includes(await sheet.t('settings.pushDeviceDescription')));
    assert.ok((await sheet.see('#push-status')).attrs['aria-live']);
    sheet.answer('GET /push/vapid-public-key', { data: { key: 'AAAA' } });
    sheet.answer('POST /push/subscribe', { ok: true });
    await sheet.click('#push-toggle');
    await sheet.says('#push-status', await sheet.t('settings.pushEnabled'));
    assert.deepEqual(await pushState(), [true, true, true]);
    sheet.answer('POST /push/unsubscribe', refusal(undefined, 500), 500);
    await sheet.click('#push-toggle');
    await sheet.says('#push-status', await sheet.t('settings.pushError'));
    assert.deepEqual(await pushState(), [true, true, true], 'still subscribed');
    await givePush({ permission: 'denied' });
    await open(NOTIFICATIONS);
    await sheet.says('#push-status', await sheet.t('settings.pushDenied'));
    assert.deepEqual(await pushState(), [false, false, false]);
  } finally { await resetPush(); }
});

test('without a service worker push is out of reach until one stands', async () => {
  try {
    await givePush({ subscribed: true, ready: false });
    await open(NOTIFICATIONS);
    await sheet.says('#push-status', await sheet.t('settings.pushUnavailable'));
    assert.deepEqual(await pushState(), [false, false, false]);
    await sheet.page.evaluate(() => /** @type {any} */ (window).__swReady());
    await sheet.says('#push-status', await sheet.t('settings.pushEnabled'));
    assert.deepEqual(await pushState(), [true, true, true]);
  } finally { await resetPush(); }
});

test('on an iPad that has not installed the app the sheet names the way to push', async () => {
  try {
    await sheet.page.evaluate(() => {
      Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' });
      Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 });
      delete /** @type {any} */ (window).Notification;
    });
    await open(NOTIFICATIONS);
    await sheet.says('#push-status', await sheet.t('settings.pushIosNotInstalled'));
    await sheet.says('#push-ios-hint', await sheet.t('settings.pushIosHomescreenHint'));
    assert.deepEqual(await pushState(), [false, false, false]);
  } finally { await resetPush(); }
});

test('the test message says what really arrived, and repairs the subscription once', async () => {
  try {
    await givePush({ subscribed: true });
    await open(NOTIFICATIONS);
    await sheet.says('#push-status', await sheet.t('settings.pushEnabled'));
    sheet.answer('GET /push/vapid-public-key', { data: { key: 'AAAA' } });
    sheet.answer('POST /push/subscribe', { ok: true });
    const press = async (/** @type {object} */ data) => {
      sheet.answer('POST /push/test', { data });
      sheet.takeRequests();
      await sheet.click('#push-test-btn');
      await sheet.until('the answer stands', () => !(/** @type {HTMLButtonElement} */ (document.querySelector('#push-test-btn')).disabled));
      return sheet.takeWrites().filter(({ path }) => path === '/push/test');
    };
    const [sent, ...more] = await press({ sent: 1, devices: 1 });
    assert.deepEqual([more.length, sent.body.endpoint], [0, 'https://push.test/1'], 'only to this device');
    assert.equal((await sheet.see('#push-status')).text, await sheet.t('settings.pushTestSent'));
    assert.equal((await press({ sent: 0, devices: 1 })).length, 2, 'once more after the repair, not again and again');
    assert.equal((await sheet.see('#push-status')).text, await sheet.t('settings.pushTestFailed'));
    await press({ sent: 0, devices: 0 });
    assert.equal((await sheet.see('#push-status')).text, await sheet.t('settings.pushTestNoDevice'));

    // The repair helped: the second message arrives.
    sheet.answer('POST /push/test', { data: { sent: 0, devices: 1 } });
    await sheet.hold('/push/vapid-public-key');
    await sheet.click('#push-test-btn');
    await sheet.until('the repair runs', () => /** @type {any} */ (window).__settingsHeld() === 1);
    sheet.answer('POST /push/test', { data: { sent: 1, devices: 1 } });
    await sheet.release();
    await sheet.says('#push-status', await sheet.t('settings.pushTestSent'));
    sheet.answer('POST /push/test', refusal(undefined, 500), 500);
    await sheet.click('#push-test-btn');
    await sheet.says('#push-status', await sheet.t('settings.pushError'));
  } finally { await resetPush(); }
});

// ------------------------------------------------------------------ notifications: daily summary (#3798)

const SUMMARY = 'GET /push/daily-summary';
/** The sheet with the time field in it: in the app the router loads that element for every page. */
async function openSummary() {
  await sheet.page.evaluate("import('/components/datepicker/index.js').then(() => customElements.whenDefined('yuvomi-datepicker')).then(() => true)");
  await open(NOTIFICATIONS);
}
const summaryWrites = () => sheet.takeWrites().filter(({ path }) => path === '/push/daily-summary').map(({ body }) => body);
/** Switch and time: `[on, usable, time shown, time]`. */
const summaryState = () => sheet.page.evaluate(() => {
  const toggle = /** @type {HTMLInputElement} */ (document.querySelector('#daily-summary-toggle'));
  const time = /** @type {any} */ (document.querySelector('#daily-summary-time'));
  return [toggle.checked, !toggle.disabled, time.getClientRects().length > 0, time.value];
});

/** Time for a request and its answer. */
const settled = () => new Promise((resolve) => { setTimeout(resolve, 150); });

test('the daily summary is switched on with its time, in the language of the app', async () => {
  sheet.answer(SUMMARY, { data: { enabled: false, time: '07:00', locale: null } });
  await openSummary();
  await sheet.until('the setting stands', () => !(/** @type {HTMLInputElement} */ (document.querySelector('#daily-summary-toggle')).disabled));
  assert.deepEqual(await summaryState(), [false, true, false, '07:00'], 'off by default, no time to choose yet');
  assert.ok((await sheet.described('#daily-summary-toggle')).includes(await sheet.t('settings.dailySummaryDescription')));
  const locale = await sheet.page.evaluate(() => document.documentElement.lang);
  sheet.takeWrites();

  sheet.answer('PUT /push/daily-summary', { data: { enabled: true, time: '07:00', locale } });
  await sheet.click('#daily-summary-toggle');
  await sheet.until('the time shows', () => /** @type {HTMLElement} */ (document.querySelector('#daily-summary-time')).getClientRects().length > 0);
  assert.deepEqual(summaryWrites(), [{ enabled: true, locale }]);

  // Typed key by key: "06" reads as a time already, and must neither be saved nor written over the rest.
  sheet.answer('PUT /push/daily-summary', { data: { enabled: true, time: '06:30', locale } });
  await sheet.page.click('#daily-summary-time .ydp__input', { count: 3 });
  await sheet.page.keyboard.type('06:30', { delay: 40 });
  assert.deepEqual(summaryWrites(), [], 'nothing goes out while somebody types');
  await sheet.page.keyboard.press('Tab');
  await settled();
  assert.deepEqual(summaryWrites(), [{ time: '06:30', locale }]);
  assert.deepEqual(await summaryState(), [true, true, true, '06:30']);

  sheet.answer('PUT /push/daily-summary', { data: { enabled: true, time: '06:45', locale } });
  await sheet.page.click('#daily-summary-time .ydp__input', { count: 3 });
  await sheet.page.keyboard.type('06:45');
  await sheet.page.keyboard.press('Enter');
  await settled();
  assert.deepEqual(summaryWrites(), [{ time: '06:45', locale }], 'Enter saves as well');
  await sheet.page.click('#daily-summary-time .ydp__input', { count: 3 });
  await sheet.page.keyboard.press('Backspace');
  await sheet.page.keyboard.press('Tab');
  await settled();
  assert.deepEqual([summaryWrites(), (await summaryState())[3]], [[], '06:45'], 'an emptied field goes back');

  // Hour and minute picked right after each other: the answer to the first never undoes the second.
  await sheet.page.evaluate(async () => {
    const { api } = await import(/** @type {string} */ ('/api.js'));
    const real = api.put;
    let stored = '06:45';
    /** @type {any} */ (window).__restorePut = () => { api.put = real; };
    /** @type {any} */ (window).__sent = [];
    api.put = async (/** @type {string} */ _path, /** @type {any} */ body) => {
      /** @type {any} */ (window).__sent.push(body.time);
      await new Promise((resolve) => { setTimeout(resolve, 60); });
      stored = body.time ?? stored;
      return { data: { enabled: true, time: stored, locale: body.locale } };
    };
    const field = /** @type {any} */ (document.querySelector('#daily-summary-time'));
    for (const picked of ['08:45', '08:15']) { field.value = picked; field.dispatchEvent(new Event('change', { bubbles: true })); }
  });
  await new Promise((resolve) => { setTimeout(resolve, 250); });
  assert.deepEqual(await sheet.page.evaluate(() => { /** @type {any} */ (window).__restorePut(); return /** @type {any} */ (window).__sent; }), ['08:45', '08:15']);
  assert.deepEqual(await summaryState(), [true, true, true, '08:15']);

  sheet.answer('PUT /push/daily-summary', refusal(undefined, 500), 500);
  await sheet.click('#daily-summary-toggle');
  await sheet.until('the failure is said', () => !(/** @type {HTMLElement} */ (document.querySelector('#daily-summary-error')).hidden));
  assert.deepEqual(await summaryState(), [true, true, true, '08:15'], 'back to what is saved');
});

test('a summary in another language than this app follows it; a setting that does not load stays closed', async () => {
  sheet.answer(SUMMARY, { data: { enabled: true, time: '07:00', locale: 'fil' } });
  sheet.answer('PUT /push/daily-summary', { data: { enabled: true, time: '07:00', locale: 'en' } });
  await openSummary();
  const locale = await sheet.page.evaluate(() => document.documentElement.lang);
  assert.deepEqual(summaryWrites(), [{ locale }]);

  sheet.answer(SUMMARY, refusal(undefined, 500), 500);
  await openSummary();
  await sheet.until('the failure is said', () => !(/** @type {HTMLElement} */ (document.querySelector('#daily-summary-error')).hidden));
  assert.equal((await summaryState())[1], false);
  sheet.answer(SUMMARY, { data: { enabled: false, time: '07:00', locale: null } });
});

// ------------------------------------------------------------------ notifications: channels

const PROVIDERS = [{ id: 'gotify', name: 'Gotify' }, { id: 'ntfy', name: 'ntfy' }, { id: 'webhook', name: 'Webhook' }, { id: 'email', name: 'Email', ready: false }];
const CHANNEL = '.notification-channel-form';

/** Opens the sheet as an admin with these channels. @param {object[]} [channels] */
async function openChannels(channels = []) {
  sheet.answer('GET /notifications/providers', { data: PROVIDERS });
  sheet.answer('GET /notifications/channels', { data: channels });
  await open(NOTIFICATIONS, {}, 'admin');
}

test('the channels of the household are up to the admins; without one the sheet says so (R23)', async () => {
  await open(NOTIFICATIONS);
  assert.equal(await sheet.see('#notification-channel-add'), null);
  assert.ok((await sheet.see('#notification-channels-section')).text.includes(await sheet.t('settings.notificationChannelAdminOnlyHint')));
  await openChannels();
  assert.ok((await sheet.see('#notification-channel-list')).text.includes(await sheet.t('settings.notificationChannelEmpty')));
  assert.equal(await sheet.see(CHANNEL), null);
  // Hint, button and the empty list stand on a card like every list of the settings (#1772).
  assert.ok(await sheet.see('.settings-card #notification-channel-add'));
  assert.ok(await sheet.see('#notification-channel-list > .settings-card'));
});

test('a channel shows and requires only the fields of its provider, and says so if mail is not set up (#944)', async () => {
  await openChannels();
  await sheet.click('#notification-channel-add');
  const field = (/** @type {string} */ name) => `${CHANNEL} [name="${name}"]`;
  const usable = () => sheet.page.$$eval(`${CHANNEL} :is(input, select, textarea)`, (all) => all.map((el) => {
    const f = /** @type {HTMLInputElement} */ (el);
    if (f.name !== 'enabled' && f.checkVisibility() === f.disabled) throw new Error(`${f.name}: shown and locked, or hidden and open`);
    return f.disabled ? null : f.name;
  }).filter(Boolean));
  const common = ['provider', 'name', 'enabled'];
  const warns = async () => (await sheet.see('.notification-email-not-ready')).shown;
  assert.deepEqual(await usable(), [...common, 'baseUrl', 'gotifyToken', 'gotifyPriority']);
  await sheet.choose(field('provider'), 'webhook');
  assert.deepEqual(await usable(), [...common, 'baseUrl', 'webhookToken', 'webhookTemplate']);
  assert.equal(await warns(), false);
  await sheet.choose(field('provider'), 'email');
  assert.deepEqual(await usable(), [...common, 'emailTo']);
  assert.equal(await warns(), true, 'while it is created, not after saving');
  await sheet.choose(field('provider'), 'ntfy');
  assert.deepEqual(await usable(), [...common, 'baseUrl', 'ntfyTopic', 'ntfyPriority', 'ntfyAuth']);
  await sheet.choose(field('ntfyAuth'), 'token');
  assert.deepEqual((await usable()).slice(-1), ['ntfyToken']);
  await sheet.choose(field('ntfyAuth'), 'basic');
  assert.deepEqual((await usable()).slice(-2), ['ntfyUsername', 'ntfyPassword']);
  await sheet.submit(CHANNEL);
  assert.ok(await sheet.fieldError(field('name')));
  assert.ok(await sheet.fieldError(field('baseUrl')));
  assert.deepEqual(sheet.takeWrites(), []);

  await sheet.choose(field('provider'), 'email');
  await sheet.fill(field('name'), 'Post');
  await sheet.fill(field('emailTo'), 'a@b.de');
  sheet.answer('POST /notifications/channels', { data: { id: 8 } });
  await sheet.submit(CHANNEL);
  await sheet.says('#notification-channel-status', await sheet.t('settings.notificationChannelSaved'));
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ provider: 'email', name: 'Post', enabled: false, config: { toAddress: 'a@b.de' } }]);
});

test('a saved channel keeps its secret, is tested and removed; a private target names the switch (#2837)', async () => {
  const saved = { id: 7, provider: 'ntfy', name: 'Handy <b>', enabled: true, config: { baseUrl: 'https://ntfy.test', topic: 'x', priority: 'high', authType: 'token' }, secretSet: true };
  await openChannels([saved]);
  assert.ok((await sheet.see(CHANNEL)).text.includes('Handy <b>'));
  const token = await sheet.see(`${CHANNEL} [name="ntfyToken"]`);
  assert.deepEqual([token.value, token.attrs.placeholder, token.attrs.type], ['', await sheet.t('settings.notificationChannelSecretKeep'), 'password']);
  sheet.answer('PUT /notifications/channels/7', { data: saved });
  await sheet.submit(CHANNEL);
  await sheet.says('#notification-channel-status', await sheet.t('settings.notificationChannelSaved'));
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ provider: 'ntfy', name: 'Handy <b>', enabled: true, config: saved.config }], 'an empty secret is not sent');

  const press = (/** @type {string} */ action) => sheet.click(`${CHANNEL} [data-action="${action}"]`);
  sheet.answer('PUT /notifications/channels/7', refusal('notifications_private_network'), 400);
  await sheet.submit(CHANNEL);
  await sheet.says('#notification-channel-status', await sheet.t('settings.notificationChannelErrorPrivateNetwork'));
  for (const [answer, status, key] of /** @type {Array<[object, number, string]>} */ ([
    [refusal(undefined, 500), 500, 'settings.notificationChannelError'], [refusal('notifications_private_network'), 400, 'settings.notificationChannelErrorPrivateNetwork'],
    [{ data: { ok: true } }, 200, 'settings.notificationChannelTestSent'],
  ])) {
    sheet.answer('POST /notifications/channels/7/test', answer, status);
    await press('test');
    await sheet.says('#notification-channel-status', await sheet.t(key));
    await sheet.until('it can be pressed again', (sel) => !/** @type {HTMLButtonElement} */ (document.querySelector(sel)).disabled, `${CHANNEL} [data-action="test"]`);
  }
  sheet.takeWrites();
  await press('delete');
  assert.ok((await sheet.answerQuestion(false)).includes(await sheet.t('settings.notificationChannelDeleteConfirmDetail')));
  assert.deepEqual(sheet.takeWrites(), []);
  sheet.answer('DELETE /notifications/channels/7', { ok: true });
  sheet.answer('GET /notifications/channels', { data: [] });
  await press('delete');
  await sheet.answerQuestion(true);
  await sheet.says('#notification-channel-status', await sheet.t('settings.notificationChannelDeleted'));
  assert.equal(await sheet.see(CHANNEL), null);
});

// ------------------------------------------------------------------ the hands of the harness

test('click, fill, choose and submit act on the element that stands, on a sheet that redraws all the time', async () => {
  // A sheet may redraw a list after it said "saved". Finding an element and acting on it in
  // two steps then acts on one that has left: no handler of the sheet hears it, no form sends.
  await sheet.page.evaluate(() => {
    const host = document.createElement('div');
    host.id = 'redrawn';
    document.body.append(host);
    /** @type {string[]} */
    const heard = /** @type {any} */ (window).__heardByHost = [];
    for (const type of ['click', 'input', 'change', 'submit']) {
      host.addEventListener(type, (event) => {
        if (type === 'submit') event.preventDefault();
        const el = /** @type {HTMLInputElement} */ (event.target);
        heard.push(`${type} ${el.localName} ${el.value ?? ''}`.trim());
      });
    }
    const draw = () => {
      const form = document.createElement('form');
      const [field, choice, plain, send] = ['input', 'select', 'button', 'button'].map((tag) => document.createElement(tag));
      choice.append(new Option('A', 'a'), new Option('B', 'b'));
      Object.assign(plain, { type: 'button', value: 'plain', textContent: 'Press' });
      Object.assign(send, { type: 'submit', value: 'send' });
      form.append(field, choice, plain, send);
      host.replaceChildren(form);
    };
    // One redraw per turn of the page: one falls between any two steps of the test.
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { if (host.isConnected) { draw(); port2.postMessage(0); } };
    draw();
    port2.postMessage(0);
  });
  const heard = () => sheet.page.evaluate(() => /** @type {any} */ (window).__heardByHost.splice(0));
  try {
    await sheet.fill('#redrawn input', 'Text');
    assert.deepEqual(await heard(), ['input input Text', 'change input Text']);
    await sheet.choose('#redrawn select', 'b');
    assert.deepEqual(await heard(), ['input select b', 'change select b']);
    await sheet.click('#redrawn button');
    assert.deepEqual(await heard(), ['click button plain']);
    await sheet.click('#redrawn button', 1);
    assert.deepEqual(await heard(), ['click button send', 'submit form']);
    await sheet.click('#redrawn button', 'Press');
    assert.deepEqual(await heard(), ['click button plain']);
    await sheet.submit('#redrawn form');
    assert.deepEqual(await heard(), ['click button send', 'submit form']);

    await assert.rejects(sheet.click('#redrawn a'), /no element for #redrawn a/);
    await assert.rejects(sheet.click('#redrawn button', 'Pres'), /no element for #redrawn button \(Pres\)/);
    await assert.rejects(sheet.fill('#redrawn textarea', 'x'), /no element for #redrawn textarea/);
    await assert.rejects(sheet.submit('#redrawn fieldset'), /no element for #redrawn fieldset/);
    await assert.rejects(sheet.choose('#redrawn select', 'c'), /offers no "c"/);
    assert.deepEqual(await heard(), [], 'a value the select lacks changes nothing');
  } finally {
    await sheet.page.evaluate(() => document.getElementById('redrawn')?.remove());
  }
});
