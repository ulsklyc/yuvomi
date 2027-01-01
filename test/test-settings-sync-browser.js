/**
 * Module: behaviour tests of the settings sheets that connect another service (Phase 4, R2)
 * Purpose: what sync-reminders, sync-calendar (its CalDAV accounts), sync-contacts, documents-storage, documents-dms and
 *          documents-live-folders (public/settings/pages/) show and send. Written against the
 *          sheets before their redraw with lit-html, so that the redraw changes no expectation.
 *
 * Run: npm run test:settings-sync-browser (builds the browser-test layout first)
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

// ------------------------------------------------------------------------- reminder lists

const REMINDERS = '#settings-section-sync-reminders';
const ACCOUNT = { id: 3, name: 'Nextcloud <b>', caldavUrl: 'https://dav.test/', lastSync: '2026-10-01T10:00:00Z' };
const TODO = { listUrl: 'https://dav.test/todo/', listName: 'Haushalt <i>', targetModule: 'tasks', enabled: true, defaultAssigneeUserIds: [], writable: true, waitingUploads: 0 };
const SHOP = { ...TODO, listUrl: 'https://dav.test/shop/', listName: 'Einkauf', targetModule: 'shopping', enabled: false, writable: false };

/** @param {object[]} accounts @param {object[]} [lists] @param {object[]} [outcomes] how the last reminder run ended, per account */
async function openReminders(accounts, lists = [], outcomes = []) {
  sheet.answer('GET /calendar/caldav/reminders/status', { data: { accounts: outcomes } });
  sheet.answer('GET /preferences', { data: PREFERENCES });
  sheet.answer('GET /family/members', { data: [{ id: 1, display_name: 'Anna Beispiel' }, { id: 2, display_name: 'Ben Beispiel' }] });
  sheet.answer('GET /calendar/caldav/accounts', { data: accounts });
  sheet.answer('GET /calendar/caldav/accounts/3/reminder-lists', { data: lists });
  await sheet.open('/settings/modules/tasks?section=sync-reminders', { role: 'admin' });
}

test('reminders: an account says how it stands, its lists by name; only a shared-to-read list carries a note', async () => {
  sheet.answer('GET /calendar/caldav/accounts/4/reminder-lists', { data: [] });
  await openReminders([ACCOUNT, { ...ACCOUNT, id: 4, name: 'iCloud', caldavUrl: 'https://p01-caldav.icloud.com/', lastSync: null }], [TODO, { ...SHOP, waitingUploads: 2 }, { ...TODO, listUrl: 'https://dav.test/off/', enabled: false }]);
  const [home, apple] = await texts(`${REMINDERS} .caldav-account-item`);
  assert.ok(home.includes('Nextcloud <b>') && home.includes('Haushalt <i>'), 'names are text');
  assert.equal((await texts(`${REMINDERS} .caldav-account-item:first-child .settings-status-summary__details li`))[0], ACCOUNT.caldavUrl);
  assert.ok(home.includes(await sheet.t('settings.connected')) && home.includes(await sheet.t('settings.enabledReminderListCount', { count: 1 })));
  assert.ok(!home.includes(await sheet.t('settings.neverSynced')) && !home.includes(await sheet.t('settings.caldavRemindersAppleNote')));
  assert.ok(apple.includes(await sheet.t('settings.notConnected')) && apple.includes(await sheet.t('settings.neverSynced')));
  assert.ok(apple.includes(await sheet.t('settings.caldavRemindersAppleNote')) && apple.includes(await sheet.t('settings.caldavRemindersEmpty')));
  const notes = await texts(`${REMINDERS} .caldav-reminder-item .caldav-reminder-note`);
  assert.deepEqual(notes, [await sheet.t('settings.reminderListReadOnlyWaiting', { count: 2 })]);
  await openReminders([ACCOUNT], [SHOP]);
  assert.deepEqual(await texts(`${REMINDERS} .caldav-reminder-item .caldav-reminder-note`), [await sheet.t('settings.reminderListReadOnly')]);
});

test('reminders: a list is switched on, sent to a module and given to people, each at once and taken back on a failure', async () => {
  await openReminders([ACCOUNT], [TODO, SHOP]);
  const row = (/** @type {number} */ n) => `${REMINDERS} .caldav-reminder-item:nth-of-type(${n})`;
  const path = 'PATCH /calendar/caldav/accounts/3/reminder-lists';
  await sheet.until('the people stand', (sel) => !document.querySelector(sel)?.disabled, `${row(1)} .caldav-reminder-assignees`);
  assert.equal((await sheet.see(`${row(1)} .caldav-reminder-assignees`)).shown, true);
  assert.equal((await sheet.see(`${row(2)} .caldav-reminder-assignees`)).shown, false, 'nobody is given a shopping entry');
  assert.equal((await sheet.see(`${row(2)} select`)).option, await sheet.t('settings.caldavReminderMapShopping'));

  sheet.answer(path, { data: {} });
  await sheet.click(`${row(2)} .caldav-reminder-checkbox`);
  await savedToast('settings.reminderListEnabled');
  await sheet.click(`${row(1)} .caldav-reminder-checkbox`);
  await savedToast('settings.reminderListDisabled');
  await sheet.choose(`${row(2)} select`, 'tasks');
  await savedToast('settings.reminderMapUpdated');
  assert.equal((await sheet.see(`${row(2)} .caldav-reminder-assignees`)).shown, true);
  // Entries were left behind in the old module (#3111): the answer says so, and so does the toast.
  sheet.answer(path, { data: { success: true, released: 2 } });
  await sheet.choose(`${row(2)} select`, 'shopping');
  await savedToast('settings.reminderMapReleased');
  await sheet.choose(`${row(2)} select`, 'tasks');
  await savedToast('settings.reminderMapReleased');
  sheet.answer(path, { data: {} });
  await sheet.click(`${row(1)} [data-user-id="2"]`);
  await savedToast('settings.reminderMapUpdated');
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [
    { listUrl: SHOP.listUrl, enabled: true, targetModule: 'shopping' },
    { listUrl: TODO.listUrl, enabled: false, targetModule: 'tasks' },
    { listUrl: SHOP.listUrl, targetModule: 'tasks' },
    { listUrl: SHOP.listUrl, targetModule: 'shopping' },
    { listUrl: SHOP.listUrl, targetModule: 'tasks' },
    { listUrl: TODO.listUrl, defaultAssigneeUserIds: [2] },
  ]);

  sheet.answer(path, refusal(undefined, 500), 500);
  await sheet.click(`${row(2)} .caldav-reminder-checkbox`);
  await failedToast();
  assert.equal((await sheet.see(`${row(2)} .caldav-reminder-checkbox`)).checked, true);
  await sheet.choose(`${row(2)} select`, 'shopping');
  await failedToast();
  const module = await sheet.see(`${row(2)} select`);
  assert.deepEqual([module.value, module.disabled], ['tasks', false]);
  assert.equal((await sheet.see(`${row(2)} .caldav-reminder-assignees`)).shown, true);
});

test('reminders: syncing reads the accounts again, refreshing asks the remote server and passes on what it says', async () => {
  await openReminders([]);
  await sheet.says('#reminders-accounts', await sheet.t('settings.caldavEmptyState'));
  sheet.answer('GET /calendar/caldav/accounts', { data: [ACCOUNT] });
  sheet.answer('GET /calendar/caldav/accounts/3/reminder-lists', { data: [TODO] });
  sheet.answer('POST /calendar/caldav/reminders/sync', { data: {} });
  await sheet.click('#reminders-sync-btn');
  await savedToast('settings.reminderSyncSuccess');
  await sheet.until('the account stands', (sel) => document.querySelector(sel), `${REMINDERS} .caldav-reminder-item`);
  sheet.answer('POST /calendar/caldav/reminders/sync', refusal('unknown_reason', 418), 418);
  await sheet.click('#reminders-sync-btn');
  assert.equal(await failedToast(), await sheet.t('settings.reminderSyncFailed'));
  assert.equal((await sheet.see('#reminders-sync-btn')).disabled, false);

  const refresh = `${REMINDERS} .caldav-account-actions button`;
  sheet.takeRequests();
  await sheet.click(refresh);
  await savedToast('settings.reminderListsRefreshed');
  assert.ok(sheet.takeRequests().some(({ path }) => path === '/calendar/caldav/accounts/3/reminder-lists?refresh=true'));
  // The toast comes before the list is read again: the next answer is set once that has happened.
  await sheet.until('the account stands again', (sel) => document.querySelector(sel), refresh);
  sheet.answer('GET /calendar/caldav/accounts/3/reminder-lists', remote('HTTP 401'), 502);
  await sheet.click(refresh);
  assert.equal(await failedToast(), await sheet.t('settings.connectionFailedDetail', { error: 'HTTP 401' }));
  assert.equal((await sheet.see(refresh)).disabled, false);
});

test('reminders: the card shows how the reminder run ended, not the calendar run, and a failed sync is no success (#3530)', async () => {
  const card = `${REMINDERS} .caldav-account-item`;
  await openReminders([{ ...ACCOUNT, lastErrorReason: 'remote_auth_failed' }], [TODO], [{ id: 3 }]);
  assert.ok((await sheet.see(card)).text.includes(await sheet.t('settings.connected')), 'the failure of the calendar run belongs to the calendar page');
  await openReminders([ACCOUNT], [TODO], [{ id: 3, lastErrorReason: 'remote_http_status', lastErrorParams: { status: 503 } }]);
  const failed = (await sheet.see(card)).text;
  assert.ok(failed.includes(await sheet.t('settings.syncPartiallyFailed')) && failed.includes(await sheet.t('settings.remoteErrorStatus', { status: 503 })), failed);
  sheet.answer('POST /calendar/caldav/reminders/sync', { data: { success: true, failedAccounts: [{ id: 3, name: 'x', reason: 'remote_auth_failed' }] } });
  sheet.answer('GET /calendar/caldav/reminders/status', { data: { accounts: [{ id: 3 }] } });
  await sheet.click('#reminders-sync-btn');
  assert.equal(await failedToast(), await sheet.t('settings.reminderSyncFailed'));
  // The list is read again after the toast; the test ends once the card stands.
  await sheet.until('the card has its new status', (sel, want) => document.querySelector(sel)?.textContent?.includes(want), card, await sheet.t('settings.connected'));
});

test('reminders: without an answer on the last run the card says so and claims no connection (#4083)', async () => {
  const card = `${REMINDERS} .caldav-account-item`;
  await openReminders([ACCOUNT], [TODO]);
  sheet.answer('GET /calendar/caldav/reminders/status', refusal(undefined, 500), 500);
  await sheet.open('/settings/modules/tasks?section=sync-reminders', { role: 'admin' });
  const { text } = await sheet.see(card);
  assert.ok(text.includes(await sheet.t('settings.diagnosticsUnknown')) && text.includes(await sheet.t('common.errorServer')), text);
  assert.ok(!text.includes(await sheet.t('settings.connected')) && text.includes(TODO.listName), text);
});

test('reminders: an account that does not answer says so on its own card; without accounts there is a second try', async () => {
  sheet.answer('GET /calendar/caldav/accounts/3/reminder-lists', remote('ECONNREFUSED'), 502);
  sheet.answer('GET /preferences', { data: PREFERENCES });
  sheet.answer('GET /calendar/caldav/reminders/status', { data: { accounts: [] } });
  sheet.answer('GET /calendar/caldav/accounts', { data: [ACCOUNT] });
  await sheet.open('/settings/modules/tasks?section=sync-reminders', { role: 'admin' });
  await sheet.says(`${REMINDERS} .settings-inline-error`, await sheet.t('settings.connectionFailedDetail', { error: 'ECONNREFUSED' }));
  assert.ok((await sheet.see(`${REMINDERS} .caldav-account-item`)).text.includes('Nextcloud <b>'));
  sheet.answer('GET /calendar/caldav/accounts', refusal(undefined, 500), 500);
  await sheet.open('/settings/modules/tasks?section=sync-reminders', { role: 'admin' });
  assert.ok(!(await sheet.see('#reminders-accounts')).text.includes('SERVER TEXT'));
  sheet.answer('GET /calendar/caldav/accounts', { data: [] });
  await sheet.click('#reminders-accounts button');
  await sheet.says('#reminders-accounts', await sheet.t('settings.caldavEmptyState'));
});

// ------------------------------------------------------------------------- overlapping reloads

/*
 * Two ways lead to a reload of the CalDAV accounts while another one still waits
 * (#3625). `older` and `newer` are the two presses; each case decides which of
 * the two reads is answered first.
 */
const ACCOUNTS_PATH = '/api/v1/calendar/caldav/accounts';
const HOME = { ...ACCOUNT, id: 3, name: 'Home' };
const WORK = { ...ACCOUNT, id: 4, name: 'Work' };

/** Time for an answer that must change nothing to change something. */
const pause = () => sheet.page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 300); }));

/** @param {{ asked: () => number }} held */
async function waiting(held) {
  const deadline = Date.now() + 8000;
  while (!held.asked()) {
    if (Date.now() > deadline) throw new Error('the request was never sent');
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }
}

const OVERLAPPING = [
  {
    what: 'reminders',
    list: '#reminders-accounts',
    part: 'reminder-lists',
    async open() {
      for (const id of [3, 4]) sheet.answer(`GET /calendar/caldav/accounts/${id}/reminder-lists`, { data: [] });
      await openReminders([HOME, WORK]);
    },
    /** The sync button, and the refresh button of a card. */
    async presses() {
      const synced = sheet.components.hold('POST', '/api/v1/calendar/caldav/reminders/sync');
      const refreshed = sheet.components.hold('GET', `${ACCOUNTS_PATH}/3/reminder-lists`);
      await sheet.click('#reminders-accounts .caldav-account-actions button');
      await sheet.click('#reminders-sync-btn');
      await waiting(synced);
      await waiting(refreshed);
      sheet.answer('GET /calendar/caldav/accounts/3/reminder-lists', { data: [] });
      return [() => synced.answer({ data: {} }), () => refreshed.answer({ data: [] })];
    },
  },
  {
    what: 'calendars',
    list: '#caldav-accounts',
    part: 'calendars',
    async open() {
      for (const id of [3, 4]) sheet.answer(`GET /calendar/caldav/accounts/${id}/calendars`, { data: [] });
      sheet.answer('GET /preferences', { data: PREFERENCES });
      sheet.answer('GET /calendar/caldav/accounts', { data: [HOME, WORK] });
      await sheet.open('/settings/modules/calendar-sync?section=sync-calendar', { role: 'admin' });
    },
    /** The sync button of each of the two cards. */
    async presses() {
      const button = '#caldav-accounts .settings-status-summary button';
      const first = sheet.components.hold('POST', '/api/v1/calendar/caldav/sync');
      await sheet.click(button, 0);
      await waiting(first);
      const second = sheet.components.hold('POST', '/api/v1/calendar/caldav/sync');
      await sheet.click(button, 1);
      await waiting(second);
      return [() => first.answer({ data: {} }), () => second.answer({ data: {} })];
    },
  },
];

for (const { what, list, part, open, presses } of OVERLAPPING) {
  const names = () => texts(`${list} .caldav-account-item .settings-status-summary__title`);

  /** Both reloads under way, the read of each one held. */
  async function overlap() {
    await open();
    assert.deepEqual(await names(), ['Home', 'Work']);
    const [startOlder, startNewer] = await presses();
    const older = sheet.components.hold('GET', ACCOUNTS_PATH);
    await startOlder();
    await waiting(older);
    const newer = sheet.components.hold('GET', ACCOUNTS_PATH);
    await startNewer();
    await waiting(newer);
    return { older, newer };
  }

  test(`${what}: two reloads that overlap list each account once, and the later one decides`, async () => {
    const { older, newer } = await overlap();
    await older.answer({ data: [HOME, WORK] });
    await pause();
    assert.deepEqual(await names(), [], 'the older read drew although a later one is under way');
    await newer.answer({ data: [{ ...HOME, name: 'Home, renamed' }, WORK] });
    await sheet.until('the accounts stand', (sel) => document.querySelectorAll(sel).length >= 2, `${list} .caldav-account-item`);
    await pause();
    assert.deepEqual(await names(), ['Home, renamed', 'Work']);
  });

  test(`${what}: an older reload that finishes last or fails changes nothing`, async () => {
    /** @type {Array<[object, number]>} */
    const late = [[{ data: [HOME, WORK] }, 200], [refusal(undefined, 500), 500]];
    for (const [body, status] of late) {
      const { older, newer } = await overlap();
      await newer.answer({ data: [{ ...HOME, name: 'Home, renamed' }, WORK] });
      await sheet.until('the accounts stand', (sel) => document.querySelectorAll(sel).length === 2, `${list} .caldav-account-item`);
      if (status >= 400) sheet.answer('GET /calendar/caldav/accounts', body, status);
      await older.answer(body, status);
      await pause();
      assert.deepEqual(await names(), ['Home, renamed', 'Work']);
      assert.equal(await sheet.see(`${list} .settings-retry-state`), null);
      assert.equal((await texts(`${list} > *`)).length, 2, 'something else stands next to the two cards');
    }
  });

  test(`${what}: an older reload that was already reading an account adds no card for it`, async () => {
    /** @type {Array<[object, number]>} */
    const late = [[{ data: [] }, 200], [remote('ECONNREFUSED'), 502]];
    for (const [body, status] of late) {
      await open();
      const [startOlder, startNewer] = await presses();
      const ofHome = sheet.components.hold('GET', `${ACCOUNTS_PATH}/3/${part}`);
      await startOlder();
      await waiting(ofHome);
      sheet.answer(`GET /calendar/caldav/accounts/3/${part}`, { data: [] });
      await startNewer();
      await sheet.until('the accounts stand', (sel) => document.querySelectorAll(sel).length === 2, `${list} .caldav-account-item`);
      if (status >= 400) sheet.answer(`GET /calendar/caldav/accounts/3/${part}`, body, status);
      await ofHome.answer(body, status);
      await pause();
      assert.deepEqual(await names(), ['Home', 'Work']);
    }
  });
}

// ------------------------------------------------------------------------- contacts

const CONTACTS = '/settings/modules/contacts';
const DAV = { id: 8, name: 'Familie <b>', cardavUrl: 'https://card.test/', username: 'anna', lastSync: '2026-10-01T10:00:00Z', lastError: null };
const BOOK = { id: 21, url: 'https://card.test/a/', name: 'Privat <i>', enabled: 1, lastError: null };
const CLUB = { ...BOOK, id: 22, url: 'https://card.test/b/', name: 'Verein', enabled: 0 };
const CARD = '#cardav-accounts .caldav-account-item';
const BOX = `${CARD} .cardav-addressbook-checkbox`;
const [SYNC, REFRESH, EDIT, REMOVE] = [`${CARD} .settings-status-summary button`, ...[1, 2, 3].map((n) => `${CARD} .caldav-account-actions button:nth-of-type(${n})`)];

/** @param {object[]} accounts @param {object[]} [books] @param {string} [role] */
async function openContacts(accounts, books = [BOOK, CLUB], role = 'admin') {
  sheet.answer('GET /preferences', { data: PREFERENCES });
  sheet.answer('GET /contacts/cardav/accounts', { data: accounts });
  sheet.answer('GET /contacts/cardav/accounts/8/addressbooks', { data: books });
  await sheet.open(CONTACTS, { role });
}

/** Whether the address books are unfolded. */
const booksOpen = async () => (await sheet.see(BOX)).shown;

test('contacts: the card says how the account stands, and the address books unfold when there is something to do', async () => {
  /** @param {object} account @param {object[]} books @param {string} key @param {string} tone @param {boolean} open */
  const stands = async (account, books, key, tone, open) => {
    await openContacts([account], books);
    const line = await sheet.see(`${CARD} .settings-status-summary__status`);
    assert.deepEqual([line.text, line.attrs['aria-live']], [await sheet.t(key), 'polite']);
    assert.ok((await sheet.see(`${CARD} .settings-status-summary`)).classes.includes(`settings-status-summary--${tone}`), `${key}: ${tone}`);
    assert.equal(await booksOpen(), open, `${key}: unfolded`);
    const sync = await sheet.see(SYNC);
    assert.equal(sync.attrs['aria-disabled'], String(!books.some((b) => /** @type {any} */ (b).enabled)));
    assert.deepEqual(await sheet.described(SYNC), [await sheet.t(key)], 'the button points to the reason');
  };
  const weight = async (/** @type {string} */ button) => (await sheet.see(button)).classes.find((/** @type {string} */ c) => /^btn--(?!sm$)/.test(c));
  await stands(DAV, [BOOK, CLUB], 'settings.connected', 'success', false);
  assert.deepEqual([await weight(SYNC), await weight(REFRESH), await weight(EDIT), await weight(REMOVE)], ['btn--secondary', 'btn--ghost', 'btn--ghost', 'btn--danger-outline'], 'the one filled button of the sheet adds an account');
  await stands({ ...DAV, lastSync: null }, [BOOK], 'settings.notSyncedYet', 'neutral', false);
  await stands(DAV, [CLUB], 'settings.noAddressbookEnabled', 'neutral', true);
  await stands({ ...DAV, lastError: 'HTTP 500' }, [{ ...BOOK, lastError: 'HTTP 500' }], 'settings.syncPartiallyFailed', 'danger', true);
  assert.equal(await sheet.see(`${CARD} .settings-inline-error`), null, 'the row carries the error, the card does not repeat it');
  assert.ok((await sheet.see(`${CARD} .caldav-calendar-item--failed`)).text.includes('HTTP 500'));
  await stands({ ...DAV, lastError: 'HTTP 401' }, [BOOK], 'settings.syncPartiallyFailed', 'danger', false);
  await sheet.says(`${CARD} .settings-status-summary__status + .settings-inline-error`, await sheet.t('settings.syncErrorDetail', { error: 'HTTP 401' }));
});

test('contacts: an address book shows its address only where the name does not tell it apart', async () => {
  await openContacts([DAV], [{ ...CLUB }, { ...CLUB, id: 23, url: 'https://card.test/c/', name: 'verein ' }, { ...CLUB, id: 24, url: 'https://card.test/d/', name: null }, { ...BOOK, enabled: 0 }]);
  assert.deepEqual(await texts(`${CARD} .caldav-calendar-name`), ['Vereinhttps://card.test/b/', 'verein https://card.test/c/', 'https://card.test/d/https://card.test/d/', 'Privat <i>']);
  // The write-back switch is a label of its own after each book.
  assert.equal((await sheet.see(`${CARD} .caldav-calendars-list label:nth-last-of-type(2) .caldav-calendar-name`)).attrs.title, 'Privat <i>\nhttps://card.test/a/');
});

test('contacts: write-back is off, asks before it goes on and needs a synced book', async () => {
  await openContacts([DAV], [BOOK, CLUB]);
  const boxes = () => sheet.page.$$eval(`${CARD} .cardav-write-back-checkbox`, (all) => all.map((box) => {
    const { checked, disabled } = /** @type {HTMLInputElement} */ (box);
    return [checked, disabled];
  }));
  const first = `${CARD} .cardav-write-back-checkbox[data-addressbook="21"]`;
  assert.deepEqual(await boxes(), [[false, false], [false, true]]);
  await sheet.click(`${CARD} .settings-disclosure button`);
  await sheet.click(first);
  await sheet.until('it asks', () => document.querySelector('dialog[open] #confirm-modal-ok'));
  await sheet.click('dialog[open] #confirm-modal-cancel');
  await sheet.until('the question is gone', () => !document.querySelector('dialog[open]'));
  assert.deepEqual(sheet.takeWrites(), [], 'no yes, nothing is switched on');
  assert.deepEqual(await boxes(), [[false, false], [false, true]]);

  sheet.answer('PUT /contacts/cardav/addressbooks/21/write-back', { data: { updated: true, writeBack: true } });
  await sheet.click(first);
  await sheet.until('it asks', () => document.querySelector('dialog[open] #confirm-modal-ok'));
  await sheet.click('dialog[open] #confirm-modal-ok');
  await savedToast('settings.cardavWriteBackOn');
  assert.deepEqual(sheet.takeWrites().map(({ path, body }) => [path, body]), [['/contacts/cardav/addressbooks/21/write-back', { enabled: true }]]);
  assert.deepEqual(await boxes(), [[true, false], [false, true]]);
});

test('contacts: a tick saves at once, card and count follow; the bulk buttons change only what differs', async () => {
  await openContacts([DAV], [{ ...BOOK, enabled: 0 }, CLUB, { ...CLUB, id: 23, name: 'Arbeit' }]);
  const head = () => sheet.see(`${CARD} .settings-disclosure button`);
  const count = async (/** @type {number} */ enabled) => (await sheet.t('settings.addressbooksEnabledOfTotal', { enabled, total: 3, count: 3 }));
  for (const id of [21, 22, 23]) sheet.answer(`PUT /contacts/cardav/addressbooks/${id}`, { data: {} });
  await sheet.click(BOX);
  await savedToast('settings.addressbookEnabled');
  assert.ok((await sheet.see(CARD)).text.includes(await count(1)), (await head())?.text);
  assert.equal((await sheet.see(`${CARD} .settings-status-summary__status`)).text, await sheet.t('settings.connected'));
  assert.ok((await sheet.see(`${CARD} .settings-status-summary`)).classes.includes('settings-status-summary--success'));
  assert.equal((await sheet.see(SYNC)).attrs['aria-disabled'], 'false');
  assert.deepEqual(sheet.takeWrites().map(({ path, body }) => [path, body]), [['/contacts/cardav/addressbooks/21', { enabled: true }]]);

  const bulk = `${CARD} .caldav-bulk-actions button`;
  await sheet.click(bulk, await sheet.t('settings.enableAll'));
  await savedToast('settings.allAddressbooksEnabled');
  assert.deepEqual(sheet.takeWrites().map(({ path }) => path).sort(), ['/contacts/cardav/addressbooks/22', '/contacts/cardav/addressbooks/23']);
  assert.ok((await sheet.see(CARD)).text.includes(await count(3)));
  sheet.answer('PUT /contacts/cardav/addressbooks/22', { ...refusal(undefined, 404), errorCode: 'addressbook_not_found' }, 404);
  await sheet.click(bulk, await sheet.t('settings.disableAll'));
  assert.equal(await failedToast(), await sheet.t('settings.cardavErrorAddressbookNotFound'));
  assert.deepEqual(await sheet.page.$$eval(BOX, (all) => all.map((box) => /** @type {HTMLInputElement} */ (box).checked)), [false, true, false], 'the one that failed stands as it was');
  assert.ok((await sheet.see(CARD)).text.includes(await count(1)));
  await sheet.click(BOX, 1);
  await failedToast();
  assert.equal(await sheet.page.$$eval(BOX, (all) => /** @type {HTMLInputElement} */ (all[1]).checked), true);

  await openContacts([DAV], [BOOK]);
  assert.equal(await sheet.see(bulk), null, 'one book needs no switch for all');
});

test('contacts: syncing waits for an address book, and says what the remote server answered', async () => {
  await openContacts([DAV], [CLUB]);
  sheet.answer('POST /contacts/cardav/accounts/8/sync', { data: {} });
  await sheet.click(SYNC);
  // A request would be on its way by now.
  await sheet.page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 200); }));
  assert.deepEqual(calls(), [], 'nothing is ticked, nothing is sent');
  await openContacts([DAV]);
  sheet.answer('POST /contacts/cardav/accounts/8/sync', { ...remote('HTTP 401'), errorCode: 'connection_failed' }, 502);
  await sheet.click(SYNC);
  assert.equal(await failedToast(), await sheet.t('settings.connectionFailedDetail', { error: 'HTTP 401' }));
  sheet.answer('POST /contacts/cardav/accounts/8/sync', { data: {} });
  sheet.answer('GET /contacts/cardav/accounts', { data: [{ ...DAV, name: 'Neu geladen' }] });
  await sheet.click(SYNC);
  await savedToast('settings.cardavSyncSuccess');
  await sheet.until('the card is read again', (sel) => document.querySelector(sel)?.textContent?.includes('Neu geladen'), CARD);
  calls();
  sheet.answer('POST /contacts/cardav/accounts/8/addressbooks/refresh', { data: [] });
  await sheet.click(REFRESH);
  await savedToast('settings.addressbooksRefreshed');
  assert.deepEqual(calls(), ['POST /contacts/cardav/accounts/8/addressbooks/refresh']);
});

test('contacts: an account is added and changed in a dialog; a change keeps the password that is there', async () => {
  await openContacts([]);
  await sheet.says('#cardav-accounts', await sheet.t('settings.cardavEmptyState'));
  await sheet.click('#cardav-add-account-btn');
  await sheet.until('the dialog opens', () => document.querySelector('dialog[open] #cardav-account-form'));
  assert.equal(await sheet.see('#cardav-password-keep'), null);
  assert.deepEqual((await sheet.see('#cardav-password')).attrs.autocomplete, 'new-password');
  await sheet.says('#cardav-account-form > .settings-form-note', await sheet.t('settings.cardavCredentialsTrustHint'));
  await sheet.submit('#cardav-account-form');
  assert.ok(await sheet.fieldError('#cardav-name'));
  assert.ok(await sheet.fieldError('#cardav-password'), 'a new account needs one');
  assert.deepEqual(calls(), []);
  await sheet.fill('#cardav-name', ' Familie ');
  await sheet.click('#cardav-account-cancel');
  assert.ok((await sheet.answerQuestion(false)).length, 'typed text is not thrown away unasked');
  await sheet.until('the dialog is back', () => !document.querySelector('#confirm-modal-ok') && !document.querySelector('#cardav-account-form')?.closest('[inert]'));
  assert.equal((await sheet.see('#cardav-name')).value, ' Familie ');
  await sheet.fill('#cardav-url', 'https://card.test/');
  await sheet.fill('#cardav-username', ' anna ');
  await sheet.fill('#cardav-password', ' geheim ');
  sheet.answer('POST /contacts/cardav/accounts', { ...refusal(undefined, 409), errorCode: 'account_duplicate' }, 409);
  await sheet.submit('#cardav-account-form');
  await sheet.says('#cardav-account-error', await sheet.t('settings.cardavErrorDuplicate'));
  sheet.takeWrites();
  sheet.answer('POST /contacts/cardav/accounts', { data: { id: 8 } });
  sheet.answer('GET /contacts/cardav/accounts', { data: [DAV] });
  sheet.answer('GET /contacts/cardav/accounts/8/addressbooks', { data: [BOOK] });
  await sheet.submit('#cardav-account-form');
  await savedToast('settings.cardavAccountAdded');
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ name: 'Familie', cardavUrl: 'https://card.test/', username: 'anna', password: ' geheim ' }]);
  await sheet.until('the account stands', (sel) => document.querySelector(sel) && !document.querySelector('#cardav-account-form'), EDIT);

  await sheet.click(EDIT);
  await sheet.until('the dialog opens', () => document.querySelector('dialog[open] #cardav-account-form'));
  assert.deepEqual([(await sheet.see('#cardav-name')).value, (await sheet.see('#cardav-url')).value, (await sheet.see('#cardav-username')).value, (await sheet.see('#cardav-password')).value],
    [DAV.name, DAV.cardavUrl, DAV.username, '']);
  assert.deepEqual(await sheet.described('#cardav-password'), [await sheet.t('settings.cardavPasswordKeepHint'), await sheet.t('settings.cardavPasswordHint')]);
  sheet.answer('PUT /contacts/cardav/accounts/8', { data: {} });
  await sheet.hold('/contacts/cardav/accounts/8');
  await sheet.submit('#cardav-account-form');
  await sheet.until('the change is on its way', () => /** @type {any} */ (window).__settingsHeld() === 1);
  await lateAnswerSpares();
  assert.deepEqual(sheet.takeWrites().map(({ method, body }) => [method, body.password]), [['PUT', '']]);
});

test('contacts: disconnecting names the account and asks first', async () => {
  await openContacts([DAV]);
  sheet.answer('DELETE /contacts/cardav/accounts/8', { ok: true });
  await sheet.click(REMOVE);
  const asked = await sheet.answerQuestion(false);
  assert.ok(asked.includes(await sheet.t('settings.disconnectAccountConfirmTitle', { name: DAV.name })) && asked.includes(await sheet.t('settings.deleteCardDAVAccountConfirm')), asked);
  assert.deepEqual(calls(), []);
  sheet.answer('GET /contacts/cardav/accounts', { data: [] });
  await sheet.click(REMOVE);
  await sheet.answerQuestion(true);
  await savedToast('settings.cardavAccountDeleted');
  assert.deepEqual(calls(), ['DELETE /contacts/cardav/accounts/8']);
  await sheet.says('#cardav-accounts', await sheet.t('settings.cardavEmptyState'));
});

test('contacts: an account whose books cannot be read stays removable and offers a second try', async () => {
  sheet.answer('GET /preferences', { data: PREFERENCES });
  sheet.answer('GET /contacts/cardav/accounts', { data: [DAV] });
  sheet.answer('GET /contacts/cardav/accounts/8/addressbooks', { ...remote('timeout'), errorCode: 'connection_failed' }, 502);
  await sheet.open(CONTACTS, { role: 'admin' });
  assert.ok((await sheet.see(CARD)).text.includes(await sheet.t('settings.notReachable')));
  await sheet.says(`${CARD} .settings-inline-error`, await sheet.t('settings.connectionFailedDetail', { error: 'timeout' }));
  assert.deepEqual(await texts(`${CARD} .caldav-account-actions button`), [await sheet.t('common.retry'), await sheet.t('settings.disconnect')]);
  sheet.answer('GET /contacts/cardav/accounts/8/addressbooks', { data: [BOOK] });
  await sheet.click(`${CARD} .caldav-account-actions button`);
  await sheet.until('the books stand', (sel) => document.querySelector(sel), BOX);

  sheet.answer('GET /contacts/cardav/accounts', { ...refusal(undefined, 500), errorCode: 'constructor' }, 500);
  await sheet.open(CONTACTS, { role: 'admin' });
  assert.ok((await sheet.see('#cardav-accounts [role="alert"]')).text.length > 5);
  assert.ok(!(await sheet.see('#cardav-accounts')).text.includes('SERVER TEXT'));
  sheet.answer('GET /contacts/cardav/accounts', { data: [] });
  await sheet.click('#cardav-accounts button');
  await sheet.says('#cardav-accounts', await sheet.t('settings.cardavEmptyState'));
});

// ------------------------------------------------------------------------- documents: where files go

const DOCUMENTS = '/settings/modules/documents';
const LOCAL = {
  enabled: false, configured: false, selected_upload_backend: 'local', active_upload_backend: 'local', url: null, username: null, base_path: '', password_configured: false,
  webdav_document_count: 0, env_controlled: {}, last_test: null, last_error: null, google_drive: { configured: false, connected: false },
};
const WEBDAV = { ...LOCAL, enabled: true, configured: true, selected_upload_backend: 'webdav', active_upload_backend: 'webdav', url: 'https://files.test/', username: 'anna', base_path: '/docs', password_configured: true };
const DRIVE = { ...LOCAL, selected_upload_backend: 'google_drive', active_upload_backend: 'google_drive', google_drive: { configured: true, connected: true, can_disconnect: true, account_email: 'a@b.test', folder_name: 'Haus <b>', document_count: 4, last_test: null, last_error: 'HTTP 403' } };
const [STORAGE_FORM, STORAGE_URL, STORAGE_ON] = ['#document-storage-form', '#document-storage-url', '#document-storage-enabled'];
const DRIVE_BOX = '#document-storage-providers-host .settings-provider';

/** @param {object} config @param {{ query?: string, accounts?: object[], live?: object[], role?: string }} [more] */
async function openDocuments(config, { query = 'section=documents-storage', accounts = [], live = [], role = 'admin' } = {}) {
  sheet.answer('GET /preferences', { data: PREFERENCES });
  sheet.answer('GET /documents/storage/config', { data: config });
  sheet.answer('GET /documents/dms/accounts', { data: accounts });
  sheet.answer('GET /documents/dms/paperless/live-settings', { data: live, meta: { can_manage: role === 'admin' } });
  await sheet.open(`${DOCUMENTS}?${query}`, { role });
}

test('storage: the card names where files go now, and one provider is unfolded: the one that needs something', async () => {
  /** @param {object} config @param {string[]} says @param {[boolean, boolean]} open */
  const shows = async (config, says, open) => {
    await openDocuments(config);
    const { text } = await sheet.see('#document-storage-status-host');
    for (const part of says) assert.ok(text.includes(part), `${part}: ${text}`);
    assert.deepEqual([(await sheet.see(STORAGE_URL)).shown, (await sheet.see(DRIVE_BOX)).shown], open);
  };
  const T = (/** @type {string} */ key) => sheet.t(`settings.documentStorage${key}`);
  await shows(LOCAL, [await sheet.t('documents.storageLocal'), await T('Database')], [false, true]);
  await shows({ ...WEBDAV, webdav_document_count: 7, last_error: 'HTTP 507' }, ['https://files.test/docs', `${await T('Count')}: 7`, `${await T('LastTest')}: ${await T('NeverTested')}`, `${await T('LastError')}: HTTP 507`], [true, false]);
  assert.ok(await sheet.see('#document-storage-status-host .settings-status-summary--warning'));
  await shows(DRIVE, ['Haus <b>', `${await T('GoogleDriveCount')}: 4`], [false, true]);
  await shows({ ...WEBDAV, active_upload_backend: 'local_folder', local_path: '/data' }, ['/data', await T('LocalEnvManaged'), await T('Override')], [false, false]);
  await shows({ ...WEBDAV, google_drive: { configured: true, connected: false } }, ['https://files.test/docs'], [false, true]);
});

test('storage: the target of new files offers only what is set up, and saves on its own button', async () => {
  await openDocuments(WEBDAV);
  const options = await sheet.page.$$eval('#document-storage-destination option', (all) => all.map((o) => [/** @type {HTMLOptionElement} */ (o).value, /** @type {HTMLOptionElement} */ (o).disabled]));
  assert.deepEqual(options, [['local', false], ['webdav', false], ['google_drive', true]]);
  assert.equal((await sheet.see('#document-storage-destination')).value, 'webdav');
  await sheet.choose('#document-storage-destination', 'local');
  assert.deepEqual(calls(), []);
  sheet.answer('PUT /documents/storage/config', remote('HTTP 500'), 502);
  await sheet.submit('#document-storage-destination-form');
  assert.equal(await failedToast(), await sheet.t('settings.documentStorageChangeFailed', { error: 'HTTP 500' }));
  sheet.takeWrites();
  sheet.answer('PUT /documents/storage/config', { data: LOCAL });
  sheet.answer('GET /documents/storage/config', { data: LOCAL });
  await sheet.submit('#document-storage-destination-form');
  await savedToast('settings.documentStorageSaved');
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ selected_upload_backend: 'local' }]);
  await sheet.until('the card follows', (want) => document.querySelector('#document-storage-status-host')?.textContent?.includes(want), await sheet.t('settings.documentStorageDatabase'));
});

test('storage: the connection is tested and saved; files that lie there make a change ask first', async () => {
  await openDocuments({ ...WEBDAV, webdav_document_count: 3 });
  assert.deepEqual([(await sheet.see(STORAGE_URL)).value, (await sheet.see('#document-storage-username')).value, (await sheet.see('#document-storage-path')).value], ['https://files.test/', 'anna', '/docs']);
  const password = await sheet.see('#document-storage-password');
  assert.deepEqual([password.value, password.attrs.placeholder], ['', '****']);
  assert.equal((await sheet.see('#document-storage-backup-warning')).shown, true);
  await sheet.click(STORAGE_ON);
  assert.equal((await sheet.see('#document-storage-backup-warning')).shown, false);
  await sheet.click(STORAGE_ON);

  const same = { enabled: true, url: 'https://files.test/', username: 'anna', path: '/docs' };
  sheet.answer('POST /documents/storage/test', remote('ECONNREFUSED'), 502);
  await sheet.click('#document-storage-test-btn');
  await sheet.says('#document-storage-test-result', await sheet.t('settings.documentStorageTestFailed', { error: 'ECONNREFUSED' }));
  assert.ok((await sheet.see('#document-storage-test-result')).classes.includes('settings-document-storage-error'));
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [same], 'a password nobody typed is not sent');
  sheet.answer('PUT /documents/storage/config', { data: {} });
  await sheet.submit(STORAGE_FORM);
  await savedToast('settings.documentStorageSaved');
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [same], 'nothing changed, nothing asked');

  await sheet.fill('#document-storage-password', 'neu');
  await sheet.submit(STORAGE_FORM);
  assert.ok((await sheet.answerQuestion(false)).includes(await sheet.t('settings.documentStorageConfirmExisting')));
  assert.deepEqual(calls(), []);
  await sheet.submit(STORAGE_FORM);
  await sheet.answerQuestion(true);
  await savedToast('settings.documentStorageSaved');
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ ...same, password: 'neu', confirm_existing_access: true }]);
});

test('storage: what the environment sets is shown, locked and not sent', async () => {
  await openDocuments({ ...WEBDAV, env_controlled: { url: true, password: true } });
  assert.deepEqual([(await sheet.see(STORAGE_URL)).disabled, (await sheet.see('#document-storage-password')).disabled, (await sheet.see('#document-storage-path')).disabled], [true, true, false]);
  assert.deepEqual(await sheet.page.$$eval('[data-env-hint]', (all) => all.filter((el) => el.checkVisibility()).map((el) => /** @type {HTMLElement} */ (el).dataset.envHint)), ['url', 'password']);
  sheet.answer('PUT /documents/storage/config', { data: {} });
  await sheet.submit(STORAGE_FORM);
  await savedToast('settings.documentStorageSaved');
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ enabled: true, username: 'anna', path: '/docs' }]);
});

test('storage: Drive says what is missing, connects over a link, is tested and disconnected', async () => {
  await openDocuments(LOCAL);
  const link = await sheet.see(`${DRIVE_BOX} .settings-form-actions a`);
  assert.deepEqual([link.attrs.href, link.attrs['aria-disabled'], link.text], [undefined, 'true', await sheet.t('settings.documentStorageGoogleDriveConnect')]);
  assert.ok((await sheet.see(`${DRIVE_BOX} .settings-provider-note--hint a`)).attrs.href.startsWith('https://github.com/ulsklyc/yuvomi/'));
  await openDocuments({ ...LOCAL, google_drive: { configured: true, connected: false } });
  assert.equal((await sheet.see(`${DRIVE_BOX} .settings-form-actions a`)).attrs.href, '/api/v1/documents/storage/google-drive/auth');
  assert.equal(await sheet.see(`${DRIVE_BOX} button`), null);

  await openDocuments(DRIVE);
  const { text } = await sheet.see(DRIVE_BOX);
  for (const part of ['a@b.test', 'Haus <b>', 'HTTP 403', await sheet.t('settings.documentStorageGoogleDriveReconnect')]) assert.ok(text.includes(part), text);
  sheet.answer('POST /documents/storage/google-drive/test', { data: {} });
  await sheet.click(`${DRIVE_BOX} button`, 0);
  await savedToast('settings.documentStorageTestSuccess');
  await sheet.until('Drive stands', (sel) => document.querySelectorAll(sel).length === 2, `${DRIVE_BOX} button`);
  calls();
  sheet.answer('DELETE /documents/storage/google-drive/disconnect', { ok: true });
  await sheet.click(`${DRIVE_BOX} button`, 1);
  assert.ok((await sheet.answerQuestion(false)).includes(await sheet.t('settings.documentStorageGoogleDriveDisconnectConfirm')));
  assert.deepEqual(calls(), []);
  sheet.answer('GET /documents/storage/config', { data: LOCAL });
  await sheet.click(`${DRIVE_BOX} button`, 1);
  await sheet.answerQuestion(true);
  await savedToast('settings.disconnectedToast', { provider: await sheet.t('settings.documentStorageGoogleDriveTitle') });
  assert.deepEqual(calls(), ['DELETE /documents/storage/google-drive/disconnect']);

  await openDocuments({ ...DRIVE, google_drive: { ...DRIVE.google_drive, can_disconnect: false } });
  const blocked = await sheet.page.$$eval(`${DRIVE_BOX} button`, (all) => [/** @type {HTMLButtonElement} */ (all[1]).disabled, /** @type {HTMLButtonElement} */ (all[1]).title]);
  assert.deepEqual(blocked, [true, await sheet.t('settings.documentStorageGoogleDriveDisconnectBlocked')]);
});

test('storage: the way back from Google is told once and leaves the address; a failed load offers a second try', async () => {
  await openDocuments(DRIVE, { query: 'section=documents-storage&drive_ok=1' });
  const ok = await sheet.see('#document-storage-banner .settings-banner');
  assert.deepEqual([ok.text, ok.attrs.role], [await sheet.t('settings.documentStorageGoogleDriveOAuthSuccess'), 'status']);
  assert.equal(await sheet.page.evaluate(() => location.search), '?section=documents-storage');
  await openDocuments(LOCAL, { query: 'section=documents-storage&drive_error=1' });
  const failed = await sheet.see('#document-storage-banner .settings-banner');
  assert.deepEqual([failed.text, failed.attrs.role], [await sheet.t('settings.documentStorageGoogleDriveOAuthError'), 'alert']);

  sheet.answer('GET /documents/storage/config', refusal(undefined, 500), 500);
  await sheet.open(`${DOCUMENTS}?section=documents-storage`, { role: 'admin' });
  assert.ok(!(await sheet.see('#document-storage-status-host')).text.includes('SERVER TEXT'));
  assert.equal(await sheet.see(STORAGE_FORM), null);
  sheet.answer('GET /documents/storage/config', { data: LOCAL });
  await sheet.click('#document-storage-status-host button');
  await sheet.until('the form stands', (sel) => document.querySelector(sel), STORAGE_FORM);
});

// ------------------------------------------------------------------------- documents: archives

const PAPERLESS = { id: '5', name: 'Archiv <b>', base_url: 'https://docs.test' };
const DMS_ROW = '#dms-account-list .dms-account-item';

test('archives: the first one is added from an open form, Papra asks for its organisation', async () => {
  await openDocuments(LOCAL);
  await sheet.says('#dms-account-list', await sheet.t('settings.dmsNone'));
  assert.equal((await sheet.see('#dms-form')).shown, true);
  assert.equal((await sheet.see('#dms-org-group')).shown, false);
  await sheet.choose('#dms-provider', 'papra');
  assert.equal((await sheet.see('#dms-org-group')).shown, true);
  await sheet.fill('#dms-name', ' Archiv ');
  await sheet.fill('#dms-url', ' https://docs.test ');
  await sheet.fill('#dms-org-id', ' org ');
  await sheet.fill('#dms-token', ' tok ');
  sheet.answer('POST /documents/dms/accounts', refusal(undefined, 500), 500);
  await sheet.submit('#dms-form');
  await sheet.until('the form says why', () => document.querySelector('#dms-form-error-host [role="alert"]'));
  assert.ok(!(await sheet.see('#dms-form-error-host')).text.includes('SERVER TEXT'));
  sheet.takeWrites();
  sheet.answer('POST /documents/dms/accounts', { data: PAPERLESS });
  sheet.answer('GET /documents/dms/accounts', { data: [PAPERLESS] });
  await sheet.submit('#dms-form');
  await savedToast('settings.dmsConnected');
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ provider: 'papra', name: 'Archiv', base_url: 'https://docs.test', api_token: ' tok ', org_id: 'org' }]);
  await sheet.until('the account stands', (sel) => document.querySelector(sel), DMS_ROW);
  assert.ok((await sheet.see(DMS_ROW)).text.includes('Archiv <b>'));
  assert.equal((await sheet.see('#dms-form')).shown, false, 'with an account the form is folded away');
  await sheet.fill('#dms-name', 'Zwei');
  await sheet.submit('#dms-form');
  await sheet.toast();
  assert.deepEqual(Object.keys(sheet.takeWrites()[0].body).sort(), ['api_token', 'base_url', 'name', 'provider'], 'Paperless has no organisation');
});

test('archives: an account is tested and removed; a removal asks first', async () => {
  await openDocuments(LOCAL, { accounts: [PAPERLESS] });
  const [check, remove] = [`${DMS_ROW} button:nth-of-type(1)`, `${DMS_ROW} button:nth-of-type(2)`];
  sheet.answer('POST /documents/dms/accounts/5/test', { data: { ok: true } });
  await sheet.click(check);
  await savedToast('settings.dmsTestOk');
  sheet.answer('POST /documents/dms/accounts/5/test', { data: { ok: false, status: 401 } });
  await sheet.click(check);
  assert.equal(await failedToast(), await sheet.t('settings.dmsTestFail', { status: 401 }));
  assert.equal((await sheet.see(check)).disabled, false);
  calls();
  sheet.answer('DELETE /documents/dms/accounts/5', { ok: true });
  await sheet.click(remove);
  const asked = await sheet.answerQuestion(false);
  assert.ok(asked.includes(await sheet.t('settings.dmsRemoveConfirm')) && asked.includes(await sheet.t('settings.dmsRemoveConfirmDetail')));
  assert.deepEqual(calls(), []);
  sheet.answer('GET /documents/dms/accounts', { data: [] });
  await sheet.click(remove);
  await sheet.answerQuestion(true);
  await sheet.says('#dms-account-list', await sheet.t('settings.dmsNone'));
  assert.deepEqual(calls(), ['DELETE /documents/dms/accounts/5']);

  sheet.answer('GET /documents/dms/accounts', refusal(undefined, 500), 500);
  await sheet.open(`${DOCUMENTS}?section=documents-dms`, { role: 'admin' });
  assert.equal(await sheet.see('#dms-form'), null);
  sheet.answer('GET /documents/dms/accounts', { data: [] });
  await sheet.click('#dms-account-list button');
  await sheet.until('the form stands', () => document.querySelector('#dms-form'));
});

// ------------------------------------------------------------------------- documents: live folders

const LIVE = { id: 6, name: 'Paperless <b>', token_mode: 'personal', has_personal_token: false, allowed_tag_ids: null, display_fields: ['created'], revision: 2 };
const LIVE_PATH = '/documents/dms/paperless/live-settings/6';
const TAGS = '[data-tags-list]';

/** @param {object} [account] @param {string} [role] */
async function openLive(account = {}, role = 'admin') {
  sheet.answer(`GET ${LIVE_PATH}/tags`, { data: [{ id: 7, name: 'Haus <i>' }, { id: 9, name: 'Auto' }], meta: { has_more: false } });
  await openDocuments(LOCAL, { live: [{ ...LIVE, ...account }], role, query: 'section=documents-live-folders' });
}

test('live folders: everybody keeps a key of their own; it is never shown again', async () => {
  await openLive({}, 'member');
  assert.equal(await sheet.see('#live-mode-6'), null, 'the rules of the account are the administration\'s');
  assert.ok((await sheet.see('[data-live-accounts]')).text.includes('Paperless <b>'));
  const [field, status, remove] = ['#live-token-6', '[data-token-status]', '[data-delete-token]'];
  const form = 'form:has(#live-token-6)';
  await sheet.says(status, await sheet.t('settings.liveFolders.tokenMissing'));
  assert.equal((await sheet.see(remove)).shown, false);
  await sheet.submit(form);
  assert.equal((await sheet.see(field)).attrs['aria-invalid'], 'true');
  assert.deepEqual(calls(), []);
  await sheet.fill(field, 'geheim');
  sheet.answer(`PUT ${LIVE_PATH}/token`, refusal('paperless_personal_token_invalid'), 400);
  await sheet.submit(form);
  await sheet.says('[data-token-error]', await sheet.t('settings.liveFolders.invalidToken'));
  sheet.takeWrites();
  sheet.answer(`PUT ${LIVE_PATH}/token`, { data: {} });
  await sheet.submit(form);
  await savedToast('settings.liveFolders.saved');
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ api_token: 'geheim' }]);
  await sheet.says(status, await sheet.t('settings.liveFolders.tokenSet'));
  assert.deepEqual([(await sheet.see(field)).value, (await sheet.see('[data-token-error]')).text], ['', '']);
  sheet.answer(`DELETE ${LIVE_PATH}/token`, { ok: true });
  await sheet.click(remove);
  await sheet.says(status, await sheet.t('settings.liveFolders.tokenMissing'));
  assert.deepEqual(calls(), [`DELETE ${LIVE_PATH}/token`]);

  await openLive({ token_mode: 'shared' }, 'member');
  assert.equal((await sheet.see(field)).shown, false);
  assert.ok((await sheet.see('[data-live-accounts]')).text.includes(await sheet.t('settings.liveFolders.sharedHint')));
});

test('live folders: the shown fields save on their own, with the revision; a failure says why and goes back', async () => {
  await openLive();
  const [created, added] = ['[data-display-fields] input[value="created"]', '[data-display-fields] input[value="added"]'];
  assert.deepEqual([(await sheet.see(created)).checked, (await sheet.see(added)).checked], [true, false]);
  sheet.answer(`PUT ${LIVE_PATH}`, { data: { ...LIVE, display_fields: ['created', 'added'], revision: 3 } });
  await sheet.click(added);
  await savedToast('settings.liveFolders.saved');
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ token_mode: 'personal', allowed_tag_ids: null, display_fields: ['created', 'added'], expected_revision: 2 }]);
  sheet.answer(`PUT ${LIVE_PATH}`, refusal('paperless_folder_changed', 409), 409);
  await sheet.click(created);
  await failedToast();
  await sheet.says('[data-policy-error]', await sheet.t('documents.paperless.errors.changed'));
  assert.deepEqual([(await sheet.see(created)).checked, (await sheet.see(created)).disabled], [true, false]);
  assert.equal(sheet.takeWrites()[0].body.expected_revision, 3);
});

test('live folders: the household allows all tags or chosen ones, and saves with one button', async () => {
  await openLive({ allowed_tag_ids: null });
  await sheet.until('the tags stand', (sel) => document.querySelectorAll(`${sel} input`).length === 2, TAGS);
  const tags = () => sheet.page.$$eval(`${TAGS} label`, (rows) => rows.map((row) => {
    const box = /** @type {HTMLInputElement} */ (row.querySelector('input'));
    return [row.textContent?.trim(), box.checked, box.disabled];
  }));
  assert.deepEqual(await tags(), [['Haus <i> (#7)', true, true], ['Auto (#9)', true, true]]);
  assert.equal((await sheet.see('[data-more-tags]')).shown, false);
  await sheet.choose('#live-tags-mode-6', 'selected');
  assert.deepEqual(await tags(), [['Haus <i> (#7)', false, false], ['Auto (#9)', false, false]]);
  await sheet.click(`${TAGS} input[value="9"]`);
  await sheet.choose('#live-mode-6', 'shared');
  sheet.answer(`PUT ${LIVE_PATH}`, { data: { ...LIVE, token_mode: 'shared', allowed_tag_ids: [9], revision: 3 } });
  await sheet.submit('form:has(#live-mode-6)');
  await savedToast('settings.liveFolders.saved');
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ token_mode: 'shared', display_fields: ['created'], allowed_tag_ids: [9], expected_revision: 2 }]);
  assert.equal((await sheet.see('#live-token-6')).shown, false, 'with a shared key nobody needs their own');
});

test('live folders: more tags load on a click, a chosen tag that is not read yet stands by its number', async () => {
  sheet.answer(`GET ${LIVE_PATH}/tags`, { data: [{ id: 7, name: 'Haus' }], meta: { has_more: true } });
  await openDocuments(LOCAL, { live: [{ ...LIVE, allowed_tag_ids: [9] }], query: 'section=documents-live-folders' });
  await sheet.until('the tags stand', (sel) => document.querySelectorAll(`${sel} input`).length === 2, TAGS);
  assert.deepEqual(await texts(`${TAGS} label`), ['#9', 'Haus (#7)']);
  sheet.answer(`GET ${LIVE_PATH}/tags`, refusal('paperless_tag_names_unavailable', 502), 502);
  await sheet.click('[data-more-tags]');
  await sheet.says('[data-policy-error]', await sheet.t('settings.liveFolders.tagNamesUnavailable'));
  sheet.answer(`GET ${LIVE_PATH}/tags`, { data: [{ id: 9, name: 'Auto' }], meta: { has_more: false } });
  sheet.takeRequests();
  await sheet.click('[data-more-tags]');
  await sheet.until('the name arrives', (sel) => document.querySelector(sel)?.textContent?.includes('Auto (#9)'), TAGS);
  assert.deepEqual(sheet.takeRequests().map(({ path }) => path), [`${LIVE_PATH}/tags?page=2`], 'a page that failed is asked for again');
  assert.deepEqual([(await sheet.see(`${TAGS} input[value="9"]`)).checked, (await sheet.see('[data-more-tags]')).shown], [true, false]);
});

test('live folders: without an account it says so; a failed load offers a second try', async () => {
  sheet.answer('GET /documents/dms/paperless/live-settings', refusal('paperless_unavailable', 502), 502);
  sheet.answer('GET /preferences', { data: PREFERENCES });
  await sheet.open(`${DOCUMENTS}?section=documents-live-folders`, { role: 'member' });
  assert.ok((await sheet.see('[data-live-accounts]')).text.includes(await sheet.t('documents.paperless.errors.unavailable')));
  sheet.answer('GET /documents/dms/paperless/live-settings', { data: [], meta: { can_manage: false } });
  await sheet.click('[data-live-accounts] button');
  await sheet.says('[data-live-accounts]', await sheet.t('settings.liveFolders.noAccounts'));
});
