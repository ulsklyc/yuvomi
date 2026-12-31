/**
 * Module: behaviour tests of the calendar synchronisation sheet (Phase 4, R2)
 * Purpose: what public/settings/pages/sync-calendar.ts shows and sends: the CalDAV accounts,
 *          Google, Outlook and Apple behind "More providers", the way back from OAuth and the
 *          default people for appointments that are already there. Written against the sheet
 *          before its redraw with lit-html, so that the redraw changes no expectation.
 *          The review of moved appointments: test-backfill-review-browser.js.
 *
 * Run: npm run test:settings-sync-calendar-browser (builds the browser-test layout first)
 * Dependencies: test/settings-sheet-harness.js, test/document-guards-harness.js
 */

import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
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
}, { timeout: 120_000 });

afterEach(async () => {
  assert.deepEqual(await sheet.finish(), [], 'the page reported errors');
}, HOOK);

// The page goes with its browser: closing one that hangs would wait without an end.
after(async () => { await harness?.close(); }, HOOK);

/** What a remote server answered, as the route passes it on: a class, never its words. */
const remote = (/** @type {string} */ detail, /** @type {object} */ more = {}) => ({ ...refusal(undefined, 502), detail, ...more });

/** `METHOD /path` of the writes since the last look. */
const calls = () => sheet.takeWrites().map(({ method, path }) => `${method} ${path}`);

/** The texts of all elements for a selector. @param {string} selector */
const texts = (selector) => sheet.page.$$eval(selector, (all) => all.map((el) => el.textContent?.replace(/\s+/g, ' ').trim() ?? ''));

/** Waits for a toast that says it failed, in the words of the app; returns them. */
async function failedToast() {
  const [type, text] = await sheet.toast();
  assert.equal(type, 'danger');
  assert.ok(text && !text.includes('SERVER TEXT'), text);
  return text;
}

/** Waits for the toast of a success. @param {string} key @param {object} [params] */
async function savedToast(key, params) {
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t(key, params)]);
}

/** Leaves another dialog open on top, answers what is held and says whether it still stands. */
async function lateAnswerSpares() {
  assert.equal(await sheet.heldCount(), 1);
  await sheet.page.evaluate(`(async () => {
    const { openModal } = await import('/components/modal/index.js');
    openModal({ title: 'x', content: '<p id="another-dialog">x</p>' });
  })()`);
  await sheet.until('the other dialog stands', () => document.querySelector('dialog[open] #another-dialog'));
  await sheet.release();
  assert.equal((await sheet.toast())[0], 'success');
  await sheet.page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 400); }));
  assert.ok(await sheet.see('dialog[open] #another-dialog'), 'a late answer closed a dialog that is not its own');
  await sheet.page.evaluate(`import('/components/modal/index.js').then(({ closeModal }) => closeModal({ force: true }))`);
  await sheet.until('it closes', () => !document.querySelector('dialog[open]'));
}

const CARD = '#caldav-accounts .caldav-account-item';
const GOOGLE = '#sync-provider-google-panel';
const OUTLOOK = '#sync-provider-outlook-panel';
const APPLE = '#sync-provider-apple-panel';
const HREF = '/settings/modules/calendar-sync?section=sync-calendar';
const REAUTH = refusal('google_reauth_required', 409);

const DAV = { id: 3, name: 'Nextcloud <b>', caldavUrl: 'https://dav.test/', lastSync: '2026-10-01T10:00:00Z', eventCount: 0 };
const HOME = { calendarUrl: 'https://dav.test/home/', calendarName: 'Familie <i>', calendarColor: '#ff0000', enabled: true, writable: true, waitingUploads: 0, default_assignee_user_ids: [], eventCount: 0 };
const CLUB = { ...HOME, calendarUrl: 'https://dav.test/club/', calendarName: 'Verein', calendarColor: null, enabled: false, writable: false };

/**
 * @param {{ accounts?: object[], calendars?: object[], google?: object, outlook?: object, apple?: object,
 *   member?: boolean, more?: boolean, query?: string }} [opts]
 */
async function openSync({ accounts = [], calendars = [], google = { configured: true }, outlook = {}, apple = {}, member = false, more = false, query = '' } = {}) {
  sheet.answer('GET /preferences', { data: PREFERENCES });
  sheet.answer('GET /family/members', { data: [{ id: 1, display_name: 'Anna Beispiel' }, { id: 2, display_name: 'Ben Muster' }] });
  sheet.answer('GET /calendar/caldav/accounts', { data: accounts });
  sheet.answer('GET /calendar/caldav/accounts/3/calendars', { data: calendars });
  sheet.answer('GET /calendar/google/status', google);
  sheet.answer('GET /calendar/outlook/status', { data: outlook });
  sheet.answer('GET /calendar/apple/status', apple);
  await sheet.open(`${HREF}${query}`, { role: 'admin' });
  // The frame keeps members out; what the sheet itself offers them is asked of it directly.
  if (member) {
    await sheet.page.evaluate(`(async () => {
      const { render } = await import('/settings/pages/sync-calendar.js');
      await render(document.querySelector('#caldav-accounts').closest('.settings-section').parentElement, { user: { id: 2, role: 'member' } });
    })()`);
  }
  if (more) await sheet.click('#sync-more-providers-trigger');
}

/** Clicks the button or link of a card by its words. @param {string} card @param {string} key @param {object} [params] */
const press = async (card, key, params) => sheet.click(`${card} .btn`, await sheet.t(key, params));

/** The words of the buttons and links of a card. @param {string} card */
const offers = (card) => texts(`${card} .btn`);

/** Waits until a part of the page contains a text. @param {string} selector @param {string} text */
const contains = (selector, text) => sheet.until(`${selector} contains "${text}"`, (sel, want) => document.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').includes(want), selector, text);

/** What the page shows a moment later, for what must not have happened. */
const pause = () => sheet.page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 200); }));

const checked = (/** @type {string} */ selector) => sheet.page.$$eval(selector, (all) => all.map((box) => /** @type {HTMLInputElement} */ (box).checked));

// ------------------------------------------------------------------------- CalDAV

test('caldav: a card says how the account stands and lists its calendars by name; a member removes and adds none', async () => {
  sheet.answer('GET /calendar/caldav/accounts/4/calendars', { data: [] });
  await openSync({ accounts: [DAV, { ...DAV, id: 4, name: 'Neu', caldavUrl: null, lastSync: null }], calendars: [HOME, CLUB, { ...CLUB, waitingUploads: 2, calendarName: '' }] });
  const [home, fresh] = await texts(CARD);
  assert.ok(home.includes('Nextcloud <b>') && home.includes('Familie <i>'), home);
  assert.equal((await texts(`${CARD}:first-child .caldav-calendar-name`))[2], CLUB.calendarUrl + await sheet.t('settings.caldavCalendarReadOnlyWaiting', { count: 2 }), 'without a name it goes by its address');
  assert.equal((await texts(`${CARD}:first-child .settings-status-summary__details li`))[1], DAV.caldavUrl);
  assert.ok(home.includes(await sheet.t('settings.connected')) && !home.includes(await sheet.t('settings.neverSynced')));
  assert.ok(home.includes(await sheet.t('settings.calendarsEnabledOfTotal', { enabled: 1, total: 3, count: 3 })));
  assert.ok(home.includes(await sheet.t('settings.sync.defaultAssigneesRoutingHint')));
  assert.ok(fresh.includes(await sheet.t('settings.notConnected')) && fresh.includes(await sheet.t('settings.neverSynced')) && fresh.includes(await sheet.t('settings.syncNow')));
  assert.deepEqual(await texts(`${CARD} .caldav-calendar-source`), [await sheet.t('settings.caldavCalendarReadOnly'), await sheet.t('settings.caldavCalendarReadOnlyWaiting', { count: 2 })]);
  assert.deepEqual(await sheet.page.$$eval(`${CARD} .caldav-calendar-color`, (all) => all.map((el) => /** @type {HTMLElement} */ (el).style.backgroundColor)), ['rgb(255, 0, 0)', 'var(--color-accent)', 'var(--color-accent)']);
  assert.deepEqual(await checked(`${CARD} .caldav-calendar-checkbox`), [true, false, false]);
  const named = await sheet.page.$$eval(`${CARD} .caldav-calendar-checkbox`, (all) => all.map((el) => document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent));
  assert.equal(named[0], HOME.calendarName, 'the tick is called like its calendar');
  assert.equal(new Set(await sheet.page.$$eval(`${CARD} .caldav-calendar-checkbox`, (all) => all.map((el) => el.getAttribute('aria-labelledby')))).size, 3);
  assert.equal((await sheet.see(`${CARD} .caldav-calendars-list`)).shown, false, 'folded while one is on');
  assert.ok((await offers(CARD)).includes(await sheet.t('common.delete')));

  await openSync({ accounts: [DAV], calendars: [CLUB], member: true });
  await contains(CARD, 'Nextcloud');
  assert.equal((await sheet.see(`${CARD} .caldav-calendars-list`)).shown, true, 'with none on, choosing is the next step');
  assert.ok((await sheet.see(CARD)).text.includes(await sheet.t('settings.calendarsNoneEnabledHint')));
  assert.ok(!(await offers(CARD)).includes(await sheet.t('common.delete')));
  assert.ok(!(await offers(CARD)).includes(await sheet.t('common.edit')), 'a member does not change the sign-in');
  assert.equal(await sheet.see('#caldav-add-account-btn'), null);
  assert.equal(await sheet.see('#sync-default-assignee-backfill-btn'), null);
});

test('caldav: without an account the sheet says so; what does not load says why and is read again', async () => {
  await openSync();
  await sheet.says('#caldav-accounts', await sheet.t('settings.caldavEmptyState'));
  sheet.answer('GET /calendar/caldav/accounts', refusal(undefined, 500), 500);
  await sheet.open(HREF, { role: 'admin' });
  assert.ok(!(await sheet.see('#caldav-accounts')).text.includes('SERVER TEXT'));
  sheet.answer('GET /calendar/caldav/accounts', { data: [DAV, { ...DAV, id: 4, name: 'Zweites' }] });
  sheet.answer('GET /calendar/caldav/accounts/3/calendars', refusal(undefined, 500), 500);
  sheet.answer('GET /calendar/caldav/accounts/4/calendars', { data: [HOME] });
  await sheet.click('#caldav-accounts button');
  await sheet.until('both cards stand', (sel) => document.querySelectorAll(sel).length === 2, CARD);
  const [broken, whole] = await texts(CARD);
  assert.ok(broken.includes(DAV.name) && broken.includes(await sheet.t('settings.notConnected')) && !broken.includes('SERVER TEXT'));
  assert.ok(await sheet.see(`${CARD} .settings-inline-error`));
  assert.ok(whole.includes('Zweites') && whole.includes(HOME.calendarName), 'one account that fails hides no other');
});

test('caldav: a tick saves at once; what a calendar brought along is only deleted on a yes', async () => {
  const full = { ...HOME, eventCount: 7 };
  await openSync({ accounts: [DAV], calendars: [full, { ...CLUB, writable: true }] });
  const box = `${CARD} .caldav-calendar-checkbox`;
  const path = 'PATCH /calendar/caldav/accounts/3/calendars';
  sheet.answer(path, { data: {} });
  await sheet.click(box, 1);
  await savedToast('settings.calendarEnabled');
  await sheet.click(box, 1);
  await savedToast('settings.calendarDisabled');
  await sheet.click(box);
  const asked = await sheet.answerQuestion(false);
  assert.ok(asked.includes(await sheet.t('settings.syncCleanup.question', { count: 7 })) && asked.includes(await sheet.t('settings.syncCleanup.detail')) && asked.includes(await sheet.t('settings.syncCleanup.keep')), asked);
  await savedToast('settings.calendarDisabled');
  await sheet.click(box);
  await savedToast('settings.calendarEnabled');
  sheet.answer(path, { data: { removed: 7 } });
  await sheet.click(box);
  await sheet.answerQuestion(true);
  await savedToast('settings.syncCleanup.removed', { count: 7 });
  sheet.answer(path, { data: {} });
  await sheet.click(box);
  await savedToast('settings.calendarEnabled');
  await sheet.click(box);
  await savedToast('settings.calendarDisabled');
  assert.deepEqual(sheet.takeWrites().map(({ body }) => [body.calendarUrl === full.calendarUrl, body.enabled, body.deleteEvents]), [
    [false, true, false], [false, false, false], [true, false, false], [true, true, false], [true, false, true], [true, true, false], [true, false, false],
  ], 'gone is gone: the last one asks nothing');

  sheet.answer(path, refusal(undefined, 500), 500);
  await sheet.click(box, 1);
  await failedToast();
  assert.deepEqual(await checked(box), [false, false]);
});

test('caldav: a run that failed for an account stands on its card, and the sync does not call it a success (#3530)', async () => {
  await openSync({ accounts: [{ ...DAV, lastErrorReason: 'remote_http_status', lastErrorParams: { status: 503 } }], calendars: [HOME] });
  const card = (await sheet.see(CARD)).text;
  assert.ok(card.includes(await sheet.t('settings.syncPartiallyFailed')) && !card.includes(await sheet.t('settings.connected')), card);
  assert.ok(card.includes(await sheet.t('settings.remoteErrorStatus', { status: 503 })), card);
  sheet.answer('POST /calendar/caldav/sync', { data: { success: true, failedAccounts: [{ id: 3, name: DAV.name, reason: 'remote_auth_failed' }] } });
  sheet.answer('GET /calendar/caldav/accounts', { data: [{ ...DAV, lastErrorReason: 'remote_auth_failed' }] });
  await press(CARD, 'settings.syncNow');
  assert.equal(await failedToast(), await sheet.t('settings.remoteErrorAuthFailed'));
  sheet.answer('POST /calendar/caldav/sync', { data: { success: true, failedAccounts: [{ id: 4, name: 'x', reason: 'remote_failed' }] } });
  sheet.answer('GET /calendar/caldav/accounts', { data: [DAV] });
  // The toast comes before the list is read again: press once the card has its new sentence.
  await contains(CARD, await sheet.t('settings.remoteErrorAuthFailed'));
  await press(CARD, 'settings.syncNow');
  await savedToast('settings.caldavSyncSuccess');
  await contains(CARD, await sheet.t('settings.connected'));
  assert.ok(!(await sheet.see(CARD)).text.includes(await sheet.t('settings.syncPartiallyFailed')));
});

test('caldav: a tick keeps the keyboard focus once it is saved', async () => {
  await openSync({ accounts: [DAV], calendars: [HOME] });
  const box = `${CARD} .caldav-calendar-checkbox`;
  const path = '/calendar/caldav/accounts/3/calendars';
  sheet.answer(`PATCH ${path}`, { data: {} });
  // The address names the section, so the frame first puts the focus on its heading.
  await sheet.until('the frame has set its focus', () => document.activeElement?.matches('.settings-section__title'));
  await sheet.click(`${CARD} .settings-disclosure__trigger`);
  await sheet.page.focus(box);
  await sheet.hold(path);
  await sheet.page.keyboard.press('Space');
  await sheet.until('it waits for the answer', (sel) => document.querySelector(sel).disabled, box);
  await sheet.release();
  await savedToast('settings.calendarDisabled');
  await sheet.until('the focus is back on the tick', (sel) => document.activeElement === document.querySelector(sel), box);
});

test('caldav: a card that cannot be drawn does not pass for an account without an answer', async () => {
  sheet.expectError(/Failed to render sync-calendar/);
  await openSync({ accounts: [DAV], calendars: /** @type {any} */ ({ broken: true }) });
  assert.equal(await sheet.see(CARD), null, 'it is not shown as "not connected"');
  assert.ok((await sheet.see('.settings-leaf .settings-retry-state')).text.includes(await sheet.t('settings.loadError')));
});

test('caldav: a calendar is given to people from its row, without touching its tick', async () => {
  await openSync({ accounts: [DAV], calendars: [{ ...HOME, default_assignee_user_ids: [1] }] });
  const trigger = `${CARD} .caldav-calendar-assignee`;
  await sheet.until('the people stand', (sel) => !document.querySelector(sel)?.disabled, trigger);
  assert.equal((await sheet.see(trigger)).text, 'Anna Beispiel');
  sheet.answer('PATCH /calendar/external-calendars', { data: {} });
  await sheet.click(`${CARD} [data-user-id="2"]`);
  await savedToast('settings.ics.updatedToast');
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ source: 'caldav', external_id: HOME.calendarUrl, default_assignee_user_ids: [1, 2] }]);
  assert.deepEqual(await checked(`${CARD} .caldav-calendar-checkbox`), [true]);
  sheet.answer('PATCH /calendar/external-calendars', refusal(undefined, 500), 500);
  await sheet.click(`${CARD} [data-user-id="1"]`);
  await failedToast();
});

test('caldav: syncing and asking for the calendars again read the card again; a failure gives the button back', async () => {
  await openSync({ accounts: [DAV], calendars: [HOME] });
  sheet.answer('POST /calendar/caldav/sync', refusal(undefined, 500), 500);
  await press(CARD, 'settings.syncNow');
  await failedToast();
  assert.equal((await sheet.see(`${CARD} .btn--secondary`)).disabled, false);
  sheet.answer('POST /calendar/caldav/sync', { data: {} });
  sheet.answer('GET /calendar/caldav/accounts/3/calendars', { data: [{ ...HOME, calendarName: 'Nach dem Sync' }] });
  await press(CARD, 'settings.syncNow');
  await savedToast('settings.caldavSyncSuccess');
  await contains(CARD, 'Nach dem Sync');
  sheet.takeRequests();
  sheet.answer('GET /calendar/caldav/accounts/3/calendars', { data: [{ ...HOME, calendarName: 'Neu gelesen' }] });
  await press(CARD, 'settings.caldavRefreshCalendars');
  await savedToast('settings.calendarsRefreshed');
  await contains(CARD, 'Neu gelesen');
  assert.ok(sheet.takeRequests().some(({ path }) => path === '/calendar/caldav/accounts/3/calendars?refresh=true'));
  sheet.answer('GET /calendar/caldav/accounts/3/calendars', remote('timeout'), 502);
  await press(CARD, 'settings.caldavRefreshCalendars');
  assert.ok((await failedToast()).includes('timeout'), 'the remote server says why');
  assert.equal((await sheet.see(`${CARD} .btn--ghost`)).disabled, false);
});

test('caldav: disconnecting names the account, and asks a second time only when appointments are there', async () => {
  await openSync({ accounts: [DAV], calendars: [HOME] });
  await press(CARD, 'common.delete');
  const asked = await sheet.answerQuestion(false);
  assert.ok(asked.includes(await sheet.t('settings.disconnectAccountConfirmTitle', { name: DAV.name })) && asked.includes(await sheet.t('settings.deleteAccountConfirm')), asked);
  assert.deepEqual(calls(), []);
  sheet.answer('DELETE /calendar/caldav/accounts/3', refusal(undefined, 500), 500);
  await press(CARD, 'common.delete');
  await sheet.answerQuestion(true);
  await failedToast();
  sheet.answer('DELETE /calendar/caldav/accounts/3', { data: {} });
  sheet.answer('GET /calendar/caldav/accounts', { data: [{ ...DAV, eventCount: 5 }] });
  await press(CARD, 'common.delete');
  await sheet.answerQuestion(true);
  await savedToast('settings.caldavAccountDeleted');
  assert.deepEqual(calls(), Array(2).fill('DELETE /calendar/caldav/accounts/3?deleteEvents=false'));
  await sheet.until('the card is read again', (sel) => document.querySelector(sel), CARD);
  sheet.answer('DELETE /calendar/caldav/accounts/3', { data: { removed: 5 } });
  sheet.answer('GET /calendar/caldav/accounts', { data: [] });
  await press(CARD, 'common.delete');
  await sheet.answerQuestion(true);
  assert.ok((await sheet.answerQuestion(true)).includes(await sheet.t('settings.syncCleanup.accountQuestion', { count: 5 })));
  await savedToast('settings.syncCleanup.removed', { count: 5 });
  assert.deepEqual(calls(), ['DELETE /calendar/caldav/accounts/3?deleteEvents=true']);
  await sheet.says('#caldav-accounts', await sheet.t('settings.caldavEmptyState'));
});

test('caldav: an account is added in a dialog that stays while something is missing or refused; a late answer closes no other', async () => {
  await openSync();
  const open = async () => {
    await sheet.click('#caldav-add-account-btn');
    await sheet.until('the dialog opens', () => document.querySelector('dialog[open] #caldav-add-form'));
  };
  await open();
  await sheet.click('#caldav-add-cancel');
  await sheet.until('it closes', () => !document.querySelector('#caldav-add-form'));
  await open();
  await sheet.fill('#caldav-password', ' geheim ');
  await sheet.click('#caldav-add-cancel');
  assert.ok((await sheet.answerQuestion(false)).length, 'a typed password is not thrown away unasked');
  assert.equal((await sheet.see('#caldav-password')).value, ' geheim ');
  assert.deepEqual(await sheet.described('#caldav-url'), [await sheet.t('settings.caldavUrlHint')]);
  assert.deepEqual(await sheet.described('#caldav-password'), [await sheet.t('settings.caldavPasswordHint')]);
  await sheet.fill('#caldav-name', ' Familie ');
  await sheet.submit('#caldav-add-form');
  await sheet.says('#caldav-add-error', await sheet.t('common.requiredFields'));
  assert.deepEqual(calls(), []);
  await sheet.fill('#caldav-url', ' https://dav.test/ ');
  await sheet.fill('#caldav-username', ' anna ');
  await sheet.fill('#caldav-password', ' geheim ');
  sheet.answer('POST /calendar/caldav/accounts', remote('HTTP 401'), 502);
  await sheet.submit('#caldav-add-form');
  await sheet.says('#caldav-add-error', await sheet.t('settings.connectionFailedDetail', { error: 'HTTP 401' }));
  sheet.takeWrites();
  sheet.answer('POST /calendar/caldav/accounts', { data: { id: 3 } });
  sheet.answer('GET /calendar/caldav/accounts', { data: [DAV] });
  sheet.answer('GET /calendar/caldav/accounts/3/calendars', { data: [CLUB] });
  await sheet.submit('#caldav-add-form');
  await savedToast('settings.caldavAccountAdded');
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ name: 'Familie', caldavUrl: 'https://dav.test/', username: 'anna', password: ' geheim ' }]);
  await sheet.until('the account stands', (sel) => document.querySelector(sel) && !document.querySelector('#caldav-add-form'), CARD);

  await open();
  for (const field of ['name', 'username', 'password']) await sheet.fill(`#caldav-${field}`, 'x');
  await sheet.fill('#caldav-url', 'https://x.test/');
  await sheet.hold('/calendar/caldav/accounts');
  await sheet.submit('#caldav-add-form');
  await sheet.until('the account is on its way', () => /** @type {any} */ (window).__settingsHeld() === 1);
  await lateAnswerSpares();
});

test('caldav: the sign-in of an account is changed in the same dialog; an empty password keeps the saved one (#3531)', async () => {
  await openSync({ accounts: [{ ...DAV, username: 'anna' }], calendars: [HOME] });
  const open = async () => {
    await press(CARD, 'common.edit');
    await sheet.until('the dialog opens', () => document.querySelector('dialog[open] #caldav-add-form'));
  };
  await open();
  assert.ok((await sheet.see('dialog[open]')).text.includes(await sheet.t('settings.caldavEditAccount')));
  for (const [field, value] of [['name', DAV.name], ['url', DAV.caldavUrl], ['username', 'anna'], ['password', '']]) {
    assert.equal((await sheet.see(`#caldav-${field}`)).value, value, field);
  }
  assert.equal('required' in (await sheet.see('#caldav-password')).attrs, false);
  assert.ok((await sheet.described('#caldav-password')).includes(await sheet.t('settings.caldavPasswordKeepHint')));

  await sheet.fill('#caldav-username', '');
  await sheet.submit('#caldav-add-form');
  await sheet.says('#caldav-add-error', await sheet.t('common.requiredFields'));
  assert.deepEqual(calls(), []);

  await sheet.fill('#caldav-username', 'ben');
  sheet.answer('PUT /calendar/caldav/accounts/3', { ...refusal(undefined, 400), errorCode: 'password_required' }, 400);
  await sheet.submit('#caldav-add-form');
  await sheet.says('#caldav-add-error', await sheet.t('settings.caldavErrorPasswordRequired'));
  sheet.answer('PUT /calendar/caldav/accounts/3', remote('HTTP 401'), 502);
  await sheet.submit('#caldav-add-form');
  await sheet.says('#caldav-add-error', await sheet.t('settings.connectionFailedDetail', { error: 'HTTP 401' }));
  sheet.takeWrites();

  await sheet.fill('#caldav-username', 'anna');
  await sheet.fill('#caldav-name', ' Umbenannt ');
  sheet.answer('PUT /calendar/caldav/accounts/3', { data: {} });
  sheet.answer('GET /calendar/caldav/accounts', { data: [{ ...DAV, name: 'Umbenannt', username: 'anna' }] });
  await sheet.submit('#caldav-add-form');
  await savedToast('settings.caldavAccountUpdated');
  assert.deepEqual(sheet.takeWrites().map(({ method, path, body }) => [method, path, body]), [
    ['PUT', '/calendar/caldav/accounts/3', { name: 'Umbenannt', caldavUrl: DAV.caldavUrl, username: 'anna', password: '' }],
  ]);
  await contains(CARD, 'Umbenannt');
  await sheet.until('the dialog is gone', () => !document.querySelector('#caldav-add-form'));
});

// ------------------------------------------------------------------------- Google

test('providers: they stand folded behind one line, each with its state; one that does not answer hides no other', async () => {
  await openSync({ google: { configured: true, connected: true, lastSync: '2026-10-01T10:00:00Z', lastError: 'quota <b>' }, member: true });
  assert.equal((await sheet.see('#sync-more-providers-panel')).shown, false);
  assert.equal((await sheet.see('#sync-more-providers-trigger')).text, await sheet.t('settings.moreProviders'));
  assert.ok((await sheet.see(GOOGLE)).text.includes(await sheet.t('settings.syncErrorDetail', { error: 'quota <b>' })));
  assert.deepEqual(await offers(GOOGLE), [await sheet.t('settings.syncNow')], 'a member syncs and changes nothing');
  assert.equal(await sheet.see(`${GOOGLE} input`), null);
  assert.ok((await sheet.see(OUTLOOK)).text.includes(await sheet.t('settings.notConfigured')));
  const apple = (await sheet.see(APPLE)).text;
  assert.ok(apple.includes(await sheet.t('settings.legacy')) && apple.includes(await sheet.t('settings.appleLegacyHint')) && apple.includes(await sheet.t('settings.appleOnlyAdmin')), apple);

  await openSync({ google: { configured: true }, member: true });
  const google = (await sheet.see(GOOGLE)).text;
  assert.ok(google.includes(await sheet.t('settings.configured')) && google.includes(await sheet.t('settings.googleOnlyAdmin')), google);
  await openSync({ google: { configured: false }, member: true });
  assert.deepEqual(await offers(GOOGLE), []);
  assert.deepEqual(await texts(`${GOOGLE} .form-hint`), [await sheet.t('settings.notConfigured')], 'the state, and no way to set it up');

  sheet.answer('GET /calendar/google/status', refusal(undefined, 500), 500);
  sheet.answer('GET /calendar/outlook/status', { data: { configured: true, accounts: [] } });
  await sheet.open(HREF, { role: 'admin' });
  assert.ok((await sheet.see(GOOGLE)).text.includes(await sheet.t('settings.notConnected')));
  assert.deepEqual(await sheet.page.$$eval(`${OUTLOOK} a`, (all) => all.map((a) => a.getAttribute('href'))), ['/api/v1/calendar/outlook/auth']);
});

test('google: an admin is led through the setup: what is missing, the address to copy, the way without', async () => {
  await openSync({ google: { configured: false, missingEnv: ['GOOGLE_CLIENT_SECRET'], redirectUri: 'http://192.168.1.20/cb"<b>' }, more: true });
  assert.deepEqual(await texts(`${GOOGLE} .settings-provider-note--hint code`), ['GOOGLE_CLIENT_SECRET']);
  assert.equal((await sheet.see(`${GOOGLE} #google-setup-redirect-uri`)).value, 'http://192.168.1.20/cb"<b>');
  assert.ok((await sheet.see(GOOGLE)).text.includes(await sheet.t('settings.googleSetupRedirectHttps')));
  assert.equal((await texts(`${GOOGLE} ol > li`)).length, 4);
  await sheet.page.evaluate(() => {
    /** @type {any} */ (window).__copied = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (/** @type {string} */ text) => { /** @type {any} */ (window).__copied.push(text); } } });
  });
  await press(GOOGLE, 'settings.googleSetupCopy');
  await savedToast('settings.googleSetupCopied');
  assert.deepEqual(await sheet.page.evaluate('window.__copied'), ['http://192.168.1.20/cb"<b>']);
  await sheet.page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    document.execCommand = () => false;
  });
  await press(GOOGLE, 'settings.googleSetupCopy');
  assert.deepEqual(await sheet.toast(), ['danger', await sheet.t('settings.googleSetupCopyFailed')]);
  assert.equal(await sheet.page.evaluate(() => document.activeElement?.id), 'google-setup-redirect-uri', 'the address stands marked');
  const guide = await sheet.page.$eval(`${GOOGLE} .settings-provider-note a`, (a) => [a.getAttribute('target'), a.getAttribute('rel'), a.getAttribute('href')]);
  assert.deepEqual(guide.slice(0, 2), ['_blank', 'noopener noreferrer']);
  assert.ok(guide[2]?.endsWith('#google-calendar-sync-optional'));
  await press(GOOGLE, 'settings.googleSetupWithoutAction');
  assert.deepEqual((await sheet.navigated()).map(([path]) => path), ['/settings/modules/calendar?section=personal-calendar-subscriptions']);

  await openSync({ google: { configured: false } });
  assert.equal((await sheet.see('#google-setup-redirect-uri')).value, `${new URL(sheet.page.url()).origin}/api/v1/calendar/google/callback`);
  assert.equal((await texts(`${GOOGLE} .settings-provider-note--hint code`)).length, 3, 'without a word from the server: all three');
  await openSync({ google: { configured: false, redirectUri: 'http://localhost:3000/cb' } });
  assert.ok(!(await sheet.see(GOOGLE)).text.includes(await sheet.t('settings.googleSetupRedirectHttps')), 'localhost is fine');

  await openSync({ google: { configured: true } });
  assert.deepEqual(await sheet.page.$$eval(`${GOOGLE} a`, (all) => all.map((a) => a.getAttribute('href'))), ['/api/v1/calendar/google/auth']);
});

const LINKED = { configured: true, connected: true, needsReauth: false, lastSync: null, mirroredEvents: 0, readonly: false };
const G_BOX = `${GOOGLE} .google-calendar-checkbox`;
const G_LOCK = `${GOOGLE} .settings-group input`;

/** @param {object} [status] @param {object[]} [calendars] */
async function openGoogle(status = LINKED, calendars = [{ id: 'g1', summary: 'Arbeit <b>', enabled: true, backgroundColor: '#00ff00', default_assignee_user_ids: [] }, { id: 'g2', enabled: false, default_assignee_user_ids: [2] }]) {
  sheet.answer('GET /calendar/google/calendars', { data: calendars });
  await openSync({ google: status, more: true });
  await sheet.until('the calendars stand', (sel, n) => document.querySelectorAll(sel).length === n, G_BOX, calendars.length);
}

test('google: calendars are switched, given to people and protected at once, and taken back on a failure', async () => {
  await openGoogle();
  assert.deepEqual(await checked(G_BOX), [true, false]);
  const text = (await sheet.see(GOOGLE)).text;
  assert.ok(text.includes('Arbeit <b>') && text.includes('g2') && text.includes(await sheet.t('settings.sync.defaultAssigneesRoutingHint')) && text.includes(await sheet.t('settings.googleReadonlyHint')));
  sheet.answer('PATCH /calendar/google/calendars', { data: {} });
  sheet.answer('PATCH /calendar/external-calendars', { data: {} });
  sheet.answer('PUT /calendar/google/readonly', { data: {} });
  await sheet.click(G_BOX, 1);
  await savedToast('settings.calendarEnabled');
  await sheet.click(G_BOX, 0);
  await savedToast('settings.calendarDisabled');
  await sheet.until('the people stand', (sel) => document.querySelectorAll(sel).length === 4, `${GOOGLE} [data-user-id]`);
  await sheet.click(`${GOOGLE} [data-user-id="1"]`, 1);
  await savedToast('settings.ics.updatedToast');
  await sheet.click(G_LOCK);
  assert.deepEqual((await sheet.writes(4)).map(({ method, body }) => [method, body]), [
    ['PATCH', { calendarId: 'g2', enabled: true }], ['PATCH', { calendarId: 'g1', enabled: false }],
    ['PATCH', { source: 'google', external_id: 'g2', default_assignee_user_ids: [2, 1] }], ['PUT', { readonly: true }],
  ]);
  sheet.answer('PATCH /calendar/google/calendars', refusal(undefined, 500), 500);
  sheet.answer('PUT /calendar/google/readonly', refusal(undefined, 500), 500);
  await sheet.click(G_BOX, 1);
  await failedToast();
  assert.deepEqual(await checked(G_BOX), [false, true]);
  await sheet.click(G_LOCK);
  await failedToast();
  assert.deepEqual(await checked(G_LOCK), [true]);

  await openGoogle({ ...LINKED, readonly: true });
  assert.deepEqual(await checked(G_LOCK), [true]);
  sheet.answer('PUT /calendar/google/readonly', { data: {} });
  await sheet.click(G_LOCK);
  assert.deepEqual((await sheet.writes()).map(({ body }) => body), [{ readonly: false }]);
  sheet.answer('GET /calendar/google/calendars', refusal(undefined, 500), 500);
  await openSync({ google: LINKED, more: true });
  await sheet.until('the list says it failed', (sel, loading) => { const el = document.querySelector(sel); return el && !el.textContent?.includes(loading); }, `${GOOGLE} .google-calendars-list`, await sheet.t('common.loading'));
  assert.ok(!(await sheet.see(GOOGLE)).text.includes('SERVER TEXT'));
  assert.ok((await offers(GOOGLE)).includes(await sheet.t('settings.syncNow')), 'another failure leaves the card as it is');
});

test('google: syncing says so on its button and leaves the card standing', async () => {
  await openGoogle();
  sheet.answer('POST /calendar/google/sync', { ok: true });
  await sheet.hold('/calendar/google/sync');
  await press(GOOGLE, 'settings.syncNow');
  const button = `${GOOGLE} .settings-sync-actions .btn--secondary`;
  await sheet.says(button, await sheet.t('settings.synchronizing'));
  assert.equal((await sheet.see(button)).disabled, true);
  await sheet.release();
  await savedToast('settings.syncSuccess', { provider: 'Google Calendar' });
  await sheet.says(button, await sheet.t('settings.syncNow'));
  assert.equal((await sheet.see(button)).disabled, false);
  sheet.answer('POST /calendar/google/sync', refusal(undefined, 500), 500);
  await press(GOOGLE, 'settings.syncNow');
  await failedToast();
  await sheet.says(button, await sheet.t('settings.syncNow'));
});

test('google: whichever request finds the login refused (#2019), the card offers to connect again and shows no toast', async () => {
  const again = async () => {
    await sheet.until('the card offers the way back', (sel) => document.querySelector(sel), `${GOOGLE} a[href="/api/v1/calendar/google/auth"]`);
    assert.deepEqual(await offers(GOOGLE), [await sheet.t('settings.outlookReconnect'), await sheet.t('settings.disconnect')]);
    assert.ok((await sheet.see(GOOGLE)).text.includes(await sheet.t('settings.outlookReauthRequired')));
    assert.equal(await sheet.see(`${GOOGLE} input`), null);
    assert.equal(await sheet.page.$$eval(GOOGLE, (all) => all.length), 1);
    await pause();
    assert.deepEqual(await sheet.takeToasts(), []);
  };
  const expired = { ...LINKED, needsReauth: true };
  /** @type {Array<[string, () => Promise<unknown>]>} */
  const ways = [
    ['POST /calendar/google/sync', () => press(GOOGLE, 'settings.syncNow')],
    ['PATCH /calendar/google/calendars', () => sheet.click(G_BOX)],
    ['PUT /calendar/google/readonly', () => sheet.click(G_LOCK)],
  ];
  for (const [call, act] of ways) {
    await openGoogle();
    sheet.answer(call, REAUTH, 409);
    sheet.answer('GET /calendar/google/status', expired);
    await act();
    await again();
  }
  await openGoogle();
  sheet.answer('POST /calendar/google/sync', REAUTH, 409);
  sheet.answer('GET /calendar/google/status', refusal(undefined, 503), 503);
  await press(GOOGLE, 'settings.syncNow');
  assert.deepEqual(await sheet.toast(), ['danger', await sheet.t('settings.outlookReauthRequired')], 'without a new state the toast says it');
  assert.ok((await offers(GOOGLE)).includes(await sheet.t('settings.syncNow')));

  sheet.answer('GET /calendar/google/calendars', REAUTH, 409);
  await openSync({ google: LINKED, more: true, member: true });
  assert.ok((await offers(GOOGLE)).includes(await sheet.t('settings.syncNow')), 'a member asks for no calendars');
  await openSync({ google: expired, member: true });
  assert.deepEqual(await offers(GOOGLE), []);
  assert.ok((await sheet.see(GOOGLE)).text.includes(await sheet.t('settings.googleOnlyAdmin')));
  sheet.answer('GET /calendar/google/calendars', REAUTH, 409);
  await sheet.hold('/calendar/google/calendars');
  await openSync({ google: LINKED });
  sheet.answer('GET /calendar/google/status', expired);
  await sheet.release();
  await again();
});

test('google and apple: disconnecting asks, then asks what happens to the appointments, and draws the sheet again', async () => {
  for (const [card, name, status, question] of /** @type {const} */ ([
    [GOOGLE, 'google', { google: { ...LINKED, mirroredEvents: 4 } }, 'settings.googleDisconnectConfirm'],
    [APPLE, 'apple', { apple: { configured: true, connected: true, mirroredEvents: 4 } }, 'settings.appleDisconnectConfirm'],
  ])) {
    const provider = name === 'google' ? 'Google Calendar' : 'Apple Calendar';
    sheet.answer('GET /calendar/google/calendars', { data: [] });
    await openSync({ ...status, more: true });
    await press(card, 'settings.disconnect');
    const asked = await sheet.answerQuestion(false);
    assert.ok(asked.includes(await sheet.t(question)) && asked.includes(await sheet.t(`${question}Detail`)), asked);
    assert.deepEqual(calls(), []);
    sheet.answer(`DELETE /calendar/${name}/disconnect`, refusal(undefined, 500), 500);
    await press(card, 'settings.disconnect');
    await sheet.answerQuestion(true);
    assert.ok((await sheet.answerQuestion(false)).includes(await sheet.t('settings.syncCleanup.accountQuestion', { count: 4 })));
    await failedToast();
    assert.deepEqual(calls(), [`DELETE /calendar/${name}/disconnect?deleteEvents=false`]);
    assert.deepEqual(await sheet.navigated(), []);
    sheet.answer(`DELETE /calendar/${name}/disconnect`, { ok: true, removed: 0 });
    await press(card, 'settings.disconnect');
    await sheet.answerQuestion(true);
    await sheet.answerQuestion(true);
    assert.deepEqual(await sheet.toast(), ['default', await sheet.t('settings.disconnectedToast', { provider })]);
    assert.deepEqual(calls(), [`DELETE /calendar/${name}/disconnect?deleteEvents=true`]);
    assert.deepEqual((await sheet.navigated()).map(([path]) => path), [HREF]);
  }
  await openSync({ google: { ...LINKED, mirroredEvents: 4 }, more: true });
  sheet.answer('DELETE /calendar/google/disconnect', { ok: true, removed: 4 });
  await press(GOOGLE, 'settings.disconnect');
  await sheet.answerQuestion(true);
  await sheet.answerQuestion(true);
  assert.deepEqual(await sheet.toast(), ['default', await sheet.t('settings.syncCleanup.removed', { count: 4 })]);
});

test('google and apple: what a disconnected account left behind is cleared from its card, which stays', async () => {
  for (const [card, name] of [[GOOGLE, 'google'], [APPLE, 'apple']]) {
    // Without credentials the card ends early; the way to clear must still be there (#820).
    await openSync({ [name]: { configured: false, mirroredEvents: 6 }, more: true });
    assert.ok((await sheet.see(card)).text.includes(await sheet.t('settings.syncCleanup.orphanHint', { count: 6 })));
    await press(card, 'settings.syncCleanup.orphanAction');
    const asked = await sheet.answerQuestion(false);
    assert.ok(asked.includes(await sheet.t('settings.syncCleanup.orphanQuestion', { count: 6 })) && asked.includes(await sheet.t('settings.syncCleanup.orphanDetail')), asked);
    assert.deepEqual(calls(), []);
    sheet.answer(`DELETE /calendar/${name}/mirrored-events`, refusal(undefined, 500), 500);
    await press(card, 'settings.syncCleanup.orphanAction');
    await sheet.answerQuestion(true);
    await failedToast();
    calls();
    sheet.answer(`DELETE /calendar/${name}/mirrored-events`, { data: { removed: 6 } });
    await press(card, 'settings.syncCleanup.orphanAction');
    await sheet.answerQuestion(true);
    await savedToast('settings.syncCleanup.removed', { count: 6 });
    assert.deepEqual(calls(), [`DELETE /calendar/${name}/mirrored-events`]);
    await sheet.until('the way to clear is gone', (sel, text) => ![...document.querySelectorAll(`${sel} button`)].some((el) => el.textContent?.trim() === text), card, await sheet.t('settings.syncCleanup.orphanAction'));
    assert.equal((await sheet.see(card)).shown, true);
    assert.deepEqual(await sheet.navigated(), []);
    await openSync({ [name]: { configured: false, mirroredEvents: 6 }, member: true });
    assert.ok(!(await offers(card)).includes(await sheet.t('settings.syncCleanup.orphanAction')));
  }
});

// ------------------------------------------------------------------------- Outlook

const OUT = { id: 5, name: 'Büro <b>', email: 'anna@office.test', lastSync: '2026-10-01T10:00:00Z', lastError: null, needsReauth: false, autoSyncCalendarId: 'o2', ownerUserId: 2 };
const O_CARD = `${OUTLOOK} .caldav-account-item`;
const O_BOX = `${O_CARD} .caldav-calendar-checkbox`;
const O_SELECT = (/** @type {number} */ n) => `${O_CARD} .settings-setting-row:nth-of-type(${n}) select`;

/** @param {object} [account] @param {boolean} [member] */
async function openOutlook(account = OUT, member = false) {
  sheet.answer('GET /calendar/outlook/accounts/5/calendars', { data: [
    { calendarId: 'o1', calendarName: 'Lesen', canEdit: false, enabled: true },
    { calendarId: 'o2', calendarName: 'Yuvomi <i>', canEdit: true, enabled: false, calendarColor: '#0000ff' },
    { calendarId: 'o3', calendarName: 'Privat', canEdit: true, enabled: false },
  ] });
  await openSync({ outlook: { configured: true, accounts: [account] }, more: !member, member });
  await sheet.until('the calendars stand', (sel) => document.querySelectorAll(sel).length === 3, O_BOX);
}

test('outlook: a card says how the account stands; a member sees the calendars and changes nothing', async () => {
  await openOutlook();
  const text = (await sheet.see(O_CARD)).text;
  assert.ok(text.includes('Büro <b>') && text.includes('anna@office.test') && text.includes('Yuvomi <i>') && text.includes(await sheet.t('settings.connected')), text);
  assert.ok(text.includes(await sheet.t('settings.calendarsEnabledOfTotal', { enabled: 1, total: 3, count: 3 })) && text.includes(await sheet.t('settings.outlookAutoSyncHint')));
  assert.deepEqual(await offers(OUTLOOK), [await sheet.t('settings.syncNow'), await sheet.t('settings.caldavRefreshCalendars'), await sheet.t('common.delete'), await sheet.t('settings.outlookConnect')]);
  await openOutlook({ ...OUT, needsReauth: true, lastError: 'token expired' });
  const expired = (await sheet.see(O_CARD)).text;
  assert.ok(expired.includes(await sheet.t('settings.outlookReauthRequired')) && expired.includes('token expired'));
  assert.deepEqual(await sheet.page.$$eval(`${O_CARD} a`, (all) => all.map((a) => a.getAttribute('href'))), ['/api/v1/calendar/outlook/auth']);
  await openOutlook({ ...OUT, lastSync: null }, true);
  assert.ok((await sheet.see(O_CARD)).text.includes(await sheet.t('settings.neverSynced')));
  assert.deepEqual(await offers(OUTLOOK), [await sheet.t('settings.syncNow')]);
  assert.equal((await sheet.see(`${O_CARD} .btn`)).disabled, true);
  assert.equal((await sheet.see(O_BOX)).disabled, true);
  assert.equal(await sheet.see(`${O_CARD} select`), null);
  await openSync({ outlook: { configured: true, accounts: [] }, member: true });
  assert.ok((await sheet.see(OUTLOOK)).text.includes(await sheet.t('settings.outlookOnlyAdmin')) && (await sheet.see(OUTLOOK)).text.includes(await sheet.t('settings.notConnected')));

  sheet.answer('GET /calendar/outlook/accounts/5/calendars', refusal(undefined, 500), 500);
  await openSync({ outlook: { configured: true, accounts: [OUT] }, more: true });
  await sheet.until('the card says it failed', (sel) => document.querySelector(sel), `${O_CARD} .settings-inline-error`);
  assert.ok((await offers(OUTLOOK)).includes(await sheet.t('common.delete')), 'the account can still be removed');
});

test('outlook: calendars, target and owner save at once; a failure brings the last saved choice back', async () => {
  await openOutlook();
  await sheet.until('the people stand', (sel) => document.querySelector(sel)?.options.length === 3, O_SELECT(2));
  assert.deepEqual([(await sheet.see(O_SELECT(1))).option, (await sheet.see(O_SELECT(2))).option], ['Yuvomi <i>', 'Ben Muster']);
  assert.deepEqual(await texts(`${O_SELECT(1)} option`), [await sheet.t('settings.outlookAutoSyncOff'), 'Yuvomi <i>', 'Privat'], 'only what can be written to');
  sheet.answer('PATCH /calendar/outlook/accounts/5/calendars', { data: {} });
  sheet.answer('PUT /calendar/outlook/accounts/5', { data: {} });
  await sheet.click(O_BOX, 1);
  await savedToast('settings.calendarEnabled');
  await sheet.click(O_BOX, 1);
  await savedToast('settings.calendarDisabled');
  await sheet.choose(O_SELECT(1), 'o3');
  await savedToast('settings.ics.updatedToast');
  await sheet.choose(O_SELECT(2), '1');
  await savedToast('settings.ics.updatedToast');
  sheet.answer('PUT /calendar/outlook/accounts/5', refusal(undefined, 500), 500);
  sheet.answer('PATCH /calendar/outlook/accounts/5/calendars', refusal(undefined, 500), 500);
  await sheet.choose(O_SELECT(1), '');
  await failedToast();
  await sheet.choose(O_SELECT(2), '');
  await failedToast();
  await sheet.click(O_BOX, 0);
  await failedToast();
  assert.deepEqual([(await sheet.see(O_SELECT(1))).value, (await sheet.see(O_SELECT(2))).value, (await sheet.see(O_SELECT(2))).disabled], ['o3', '1', false]);
  assert.deepEqual(await checked(O_BOX), [true, false, false]);
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [
    { calendarId: 'o2', enabled: true }, { calendarId: 'o2', enabled: false },
    { autoSyncCalendarId: 'o3' }, { ownerUserId: 1 }, { autoSyncCalendarId: null }, { ownerUserId: null }, { calendarId: 'o1', enabled: false },
  ]);
});

test('outlook: syncing, reading the calendars again and disconnecting draw the sheet again', async () => {
  await openOutlook();
  const again = async () => {
    await sheet.until('the sheet is drawn again', () => /** @type {any} */ (window).__settingsNavigated.length === 1);
    assert.deepEqual((await sheet.navigated()).map(([path]) => path), [HREF]);
    await openOutlook();
  };
  sheet.answer('POST /calendar/outlook/sync', remote('HTTP 503'), 502);
  await press(O_CARD, 'settings.syncNow');
  assert.ok((await failedToast()).includes('HTTP 503'));
  assert.equal((await sheet.see(`${O_CARD} .btn`)).disabled, false);
  sheet.answer('POST /calendar/outlook/sync', { ok: true });
  await press(O_CARD, 'settings.syncNow');
  await savedToast('settings.syncSuccess', { provider: 'Outlook' });
  await again();
  sheet.takeRequests();
  await press(O_CARD, 'settings.caldavRefreshCalendars');
  await savedToast('settings.calendarsRefreshed');
  assert.deepEqual(sheet.takeRequests().map(({ path }) => path), ['/calendar/outlook/accounts/5/calendars?refresh=true']);
  await again();
  sheet.answer('GET /calendar/outlook/accounts/5/calendars', remote('timeout'), 502);
  await press(O_CARD, 'settings.caldavRefreshCalendars');
  assert.ok((await failedToast()).includes('timeout'));
  assert.equal((await sheet.see(`${O_CARD} .btn--ghost`)).disabled, false);
  await openOutlook();
  await press(O_CARD, 'common.delete');
  const asked = await sheet.answerQuestion(false);
  assert.ok(asked.includes(await sheet.t('settings.disconnectAccountConfirmTitle', { name: OUT.name })) && asked.includes(await sheet.t('settings.outlookDisconnectConfirm')), asked);
  assert.deepEqual(calls(), []);
  sheet.answer('DELETE /calendar/outlook/accounts/5', { ok: true });
  await press(O_CARD, 'common.delete');
  await sheet.answerQuestion(true);
  assert.deepEqual(await sheet.toast(), ['default', await sheet.t('settings.disconnectedToast', { provider: 'Outlook' })]);
  assert.deepEqual(calls(), ['DELETE /calendar/outlook/accounts/5']);
  await again();
});

// ------------------------------------------------------------------------- Apple

test('apple: the form checks its fields, says what the server answered and draws the sheet again', async () => {
  await openSync({ apple: { configured: false }, more: true });
  const form = `${APPLE} form`;
  assert.deepEqual(await sheet.described('#apple-password'), [await sheet.t('settings.applePasswordHint')]);
  await sheet.fill('#apple-username', 'keine-adresse');
  await sheet.submit(form);
  assert.deepEqual(await sheet.page.$$eval(`${form} [aria-invalid="true"]`, (all) => all.map((el) => el.id)), ['apple-caldav-url', 'apple-username', 'apple-password']);
  assert.deepEqual(calls(), []);
  await sheet.fill('#apple-caldav-url', 'https://caldav.icloud.test');
  await sheet.fill('#apple-username', 'anna@icloud.test');
  await sheet.fill('#apple-password', ' abcd ');
  sheet.answer('POST /calendar/apple/connect', remote('HTTP 401'), 502);
  await sheet.submit(form);
  await sheet.says('#apple-connect-error', await sheet.t('settings.connectionFailedDetail', { error: 'HTTP 401' }));
  await sheet.says('#apple-connect-btn', await sheet.t('settings.appleConnectBtn'));
  assert.equal((await sheet.see('#apple-connect-btn')).disabled, false);
  sheet.takeWrites();
  sheet.answer('POST /calendar/apple/connect', { ok: true });
  await sheet.hold('/calendar/apple/connect');
  await sheet.submit(form);
  await sheet.says('#apple-connect-btn', await sheet.t('settings.appleConnecting'));
  assert.deepEqual([(await sheet.see('#apple-connect-btn')).disabled, (await sheet.see('#apple-connect-error')).shown], [true, false]);
  await sheet.release();
  await savedToast('settings.appleConnectedToast');
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ url: 'https://caldav.icloud.test', username: 'anna@icloud.test', password: ' abcd ' }]);
  assert.deepEqual((await sheet.navigated()).map(([path]) => path), [HREF]);
});

test('apple: a connected calendar syncs and says what failed last; credentials from the environment stay', async () => {
  await openSync({ apple: { configured: true, connected: true, lastSync: '2026-10-01T10:00:00Z', lastError: 'gone <b>' }, more: true });
  assert.ok((await sheet.see(APPLE)).text.includes(await sheet.t('settings.syncErrorDetail', { error: 'gone <b>' })));
  assert.equal(await sheet.see(`${APPLE} form`), null);
  sheet.answer('POST /calendar/apple/sync', { ok: true });
  await sheet.hold('/calendar/apple/sync');
  await press(APPLE, 'settings.syncNow');
  await sheet.says(`${APPLE} .btn--secondary`, await sheet.t('settings.synchronizing'));
  assert.equal((await sheet.see(`${APPLE} .btn--secondary`)).disabled, true);
  await sheet.release();
  await savedToast('settings.syncSuccess', { provider: 'Apple Calendar' });
  await sheet.says(`${APPLE} .btn--secondary`, await sheet.t('settings.syncNow'));
  sheet.answer('POST /calendar/apple/sync', remote('HTTP 500'), 502);
  await press(APPLE, 'settings.syncNow');
  assert.ok((await failedToast()).includes('HTTP 500'));
  assert.equal((await sheet.see(`${APPLE} .btn--secondary`)).disabled, false);
  await openSync({ apple: { configured: true, connected: false } });
  assert.deepEqual(await offers(APPLE), [await sheet.t('settings.syncNow')]);
  assert.ok((await sheet.see(APPLE)).text.includes(await sheet.t('settings.configured')));
});

// ------------------------------------------------------------------------- the way back

test('google, outlook and apple: an answer that comes after the sheet was left says so and draws nothing (#3626)', async () => {
  const yes = () => sheet.answerQuestion(true);
  /** @type {Array<[string, string, () => Promise<unknown>]>} */
  const actions = [
    ['POST /calendar/apple/connect', 'success', async () => {
      await sheet.fill('#apple-caldav-url', 'https://caldav.icloud.test');
      await sheet.fill('#apple-username', 'anna@icloud.test');
      await sheet.fill('#apple-password', 'abcd');
      await sheet.submit(`${APPLE} form`);
    }],
    ['DELETE /calendar/apple/disconnect', 'default', async () => { await press(APPLE, 'settings.disconnect'); await yes(); }],
    ['DELETE /calendar/google/disconnect', 'default', async () => { await press(GOOGLE, 'settings.disconnect'); await yes(); }],
    ['POST /calendar/outlook/sync', 'success', () => press(O_CARD, 'settings.syncNow')],
    ['GET /calendar/outlook/accounts/5/calendars', 'success', () => press(O_CARD, 'settings.caldavRefreshCalendars')],
    ['DELETE /calendar/outlook/accounts/5', 'default', async () => { await press(O_CARD, 'common.delete'); await yes(); }],
  ];
  for (const [call, tone, act] of actions) {
    const linked = call !== 'POST /calendar/apple/connect';
    sheet.answer('GET /calendar/google/calendars', { data: [] });
    sheet.answer('GET /calendar/outlook/accounts/5/calendars', { data: [] });
    await openSync({ google: LINKED, outlook: { configured: true, accounts: [OUT] }, apple: { configured: linked, connected: linked }, more: true });
    await sheet.until('the Outlook card stands', (sel) => document.querySelector(sel), O_CARD);
    sheet.answer(call, { ok: true, data: [] });
    await sheet.hold(call.split(' ')[1]);
    await act();
    await sheet.until(`${call} waits`, () => /** @type {any} */ (window).__settingsHeld() === 1);
    await sheet.page.evaluate(() => { history.pushState(null, '', '/notes'); });
    await sheet.release();
    assert.equal((await sheet.toast())[0], tone, call);
    await pause();
    assert.deepEqual(await sheet.navigated(), [], call);
  }
});

/** The notices at the top of the sheet: words, links and role of each. */
const notices = () => sheet.page.$$eval('.settings-banner--error', (all) => all
  .filter((el) => !el.closest('#sync-calendar-banner'))
  .map((el) => ({ text: el.textContent?.replace(/\s+/g, ' ').trim(), links: [...el.querySelectorAll('a')].map((a) => a.getAttribute('href')), role: el.getAttribute('role') })));

test('the notice at the top (#3663): each refused sign-in with its own way back, gone once disconnected', async () => {
  const google = { ...LINKED, needsReauth: true };
  const outlook = { configured: true, accounts: [OUT, { ...OUT, id: 6, needsReauth: true }] };
  sheet.answer('GET /calendar/outlook/accounts/5/calendars', { data: [] });
  sheet.answer('GET /calendar/outlook/accounts/6/calendars', { data: [] });
  sheet.answer('GET /calendar/google/calendars', { data: [] });
  const expired = await sheet.t('settings.outlookReauthRequired');
  const again = await sheet.t('settings.outlookReconnect');
  const notice = async (/** @type {string} */ key, /** @type {string[]} */ links, more = '') => ({ text: `${await sheet.t(key)}: ${expired}${more}`, links, role: 'alert' });
  const G = await notice('settings.googleCalendar', ['/api/v1/calendar/google/auth'], again);
  const O = await notice('settings.outlookCalendar', ['/api/v1/calendar/outlook/auth'], again);

  await openSync({ google });
  assert.deepEqual(await notices(), [G]);
  await openSync({ google: LINKED, outlook });
  assert.deepEqual(await notices(), [O]);
  await openSync({ google, outlook });
  assert.deepEqual(await notices(), [G, O]);
  sheet.answer('DELETE /calendar/google/disconnect', { ok: true });
  await sheet.navigated();
  await press(GOOGLE, 'settings.disconnect');
  await sheet.answerQuestion(true);
  await sheet.toast();
  await sheet.until('the sheet is drawn again', () => /** @type {any} */ (window).__settingsNavigated?.length === 1);
  await openSync({ google: { configured: true, connected: false, needsReauth: false }, outlook: { configured: true, accounts: [] } });
  assert.deepEqual(await notices(), [], 'nothing connected, nothing to reconnect');

  // Without the credentials the link would end on a 503 (#4115).
  const missing = await sheet.t('settings.notConfigured');
  await openSync({ google: { ...google, configured: false }, outlook: { ...outlook, configured: false } });
  assert.deepEqual(await notices(), [await notice('settings.googleCalendar', [], missing), await notice('settings.outlookCalendar', [], missing)]);
  await openSync({ google, member: true });
  assert.deepEqual((await notices()).at(-1), await notice('settings.googleCalendar', []), 'a member is told and offered nothing');
});

test('the notice at the top comes up when a sign-in is refused while the sheet is open (#4115)', async () => {
  await openGoogle();
  assert.deepEqual(await notices(), []);
  sheet.answer('POST /calendar/google/sync', REAUTH, 409);
  sheet.answer('PUT /calendar/google/readonly', REAUTH, 409);
  sheet.answer('GET /calendar/google/status', { ...LINKED, needsReauth: true });
  // Both leave before either is refused; the notice comes once.
  sheet.takeWrites();
  await sheet.page.evaluate((lock, card, words) => {
    /** @type {HTMLElement} */ (document.querySelector(lock)).click();
    /** @type {HTMLElement[]} */ ([...document.querySelectorAll(`${card} .btn`)]).find((el) => el.textContent?.trim() === words)?.click();
  }, G_LOCK, GOOGLE, await sheet.t('settings.syncNow'));
  await sheet.until('the notice stands', () => document.querySelector('.settings-banner--error'));
  await pause();
  assert.deepEqual(calls().sort(), ['POST /calendar/google/sync', 'PUT /calendar/google/readonly']);
  assert.deepEqual((await notices()).map(({ links }) => links), [['/api/v1/calendar/google/auth']]);

  await openOutlook();
  sheet.answer('GET /calendar/outlook/accounts/5/calendars', refusal('outlook_reauth_required', 409), 409);
  await sheet.navigated();
  await press(O_CARD, 'settings.caldavRefreshCalendars');
  assert.deepEqual(await sheet.toast(), ['danger', await sheet.t('settings.outlookReauthRequired')]);
  await sheet.until('the sheet is drawn again', () => /** @type {any} */ (window).__settingsNavigated?.length === 1);
  assert.deepEqual((await sheet.navigated()).map(([path]) => path), [HREF]);
});

test('the way back from OAuth: the banner says how it went, the providers open, the address is cleared', async () => {
  for (const [query, key, role, card] of [
    ['sync_ok=google', 'settings.syncSuccessGoogle', 'status', GOOGLE], ['sync_ok=outlook', 'settings.syncSuccessOutlook', 'status', OUTLOOK],
    ['sync_error=outlook', 'settings.syncErrorOutlook', 'alert', OUTLOOK], ['sync_error=google', 'settings.syncErrorGoogle', 'alert', GOOGLE],
  ]) {
    await openSync({ query: `&keep=1&${query}` });
    await sheet.says('#sync-calendar-banner', await sheet.t(key));
    const banner = await sheet.see('#sync-calendar-banner > div');
    assert.equal(banner.attrs.role, role);
    assert.ok(banner.classes.includes(role === 'status' ? 'settings-banner--success' : 'settings-banner--error'));
    assert.equal((await sheet.see(card)).shown, true);
    assert.equal((await sheet.see('#sync-more-providers-trigger')).attrs['aria-expanded'], 'true');
    const search = new URL(await sheet.page.evaluate(() => location.href)).searchParams;
    assert.deepEqual([search.get('sync_ok'), search.get('sync_error'), search.get('keep')], [null, null, '1']);
  }
  await openSync();
  assert.equal((await sheet.see('#sync-calendar-banner')).text, '');
});

// ------------------------------------------------------------------------- default people, afterwards

const BACKFILL = '#sync-default-assignee-backfill-btn';
const ENDPOINT = '/calendar/external-calendars/default-assignee-backfill';

test('default people: the count comes before the question, and what was counted goes with the yes', async () => {
  await openSync();
  sheet.answer(`GET ${ENDPOINT}`, { data: { count: 0, moved: [] } });
  await sheet.click(BACKFILL);
  assert.deepEqual(await sheet.toast(), ['default', await sheet.t('settings.sync.backfillNone')]);
  sheet.answer(`GET ${ENDPOINT}`, refusal(undefined, 500), 500);
  await sheet.click(BACKFILL);
  await failedToast();
  sheet.answer(`GET ${ENDPOINT}`, { data: { count: 3, token: 'abc', moved: [] } });
  await sheet.click(BACKFILL);
  const asked = await sheet.answerQuestion(false);
  assert.ok(asked.includes(await sheet.t('settings.sync.backfillQuestion', { count: 3 })) && asked.includes(await sheet.t('settings.sync.backfillDetail')), asked);
  assert.deepEqual(calls(), []);
  sheet.answer(`POST ${ENDPOINT}`, { data: { assigned: 3 } });
  await sheet.click(BACKFILL);
  await sheet.answerQuestion(true);
  await savedToast('settings.sync.backfillDone', { count: 3 });
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ expected_count: 3, expected_token: 'abc', moves: [] }]);
  for (const [status, expected] of /** @type {const} */ ([[409, 'warning'], [500, 'danger']])) {
    sheet.answer(`POST ${ENDPOINT}`, refusal(undefined, status), status);
    await sheet.click(BACKFILL);
    await sheet.answerQuestion(true);
    const [type, text] = await sheet.toast();
    assert.equal(type, expected);
    assert.equal(text === await sheet.t('settings.sync.backfillChanged'), status === 409, text);
  }
});

test('default people: a count that arrives after the page is left, or behind another dialog, asks nothing', async () => {
  sheet.answer(`GET ${ENDPOINT}`, { data: { count: 3, token: 'abc', moved: [] } });
  for (const leave of [
    "import('/components/modal/index.js').then((m) => m.openModal({ title: 'x', content: '<p id=\"another-dialog\">x</p>' }))",
    "import('/components/modal/lifecycle.js').then((m) => m.leaveModalRoute())",
  ]) {
    await openSync();
    await sheet.hold(ENDPOINT);
    await sheet.click(BACKFILL);
    await sheet.until('the count is on its way', () => /** @type {any} */ (window).__settingsHeld() === 1);
    await sheet.page.evaluate(leave.replace(/\)$/, ').then(() => {})'));
    await sheet.release();
    await pause();
    assert.equal(await sheet.see('#confirm-modal-ok'), null, leave);
    await sheet.page.evaluate("import('/components/modal/index.js').then((m) => m.closeModal({ force: true })).then(() => {})");
    await sheet.until('it closes', () => !document.querySelector('dialog[open]'));
  }
});
