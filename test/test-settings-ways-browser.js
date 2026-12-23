/**
 * Module: behaviour tests of the settings page's ways (Phase 4, R1 3a)
 * Purpose: which page an address of the settings draws - list, sheet or another
 *          address - and how one becomes the other: the first draw, the soft change
 *          of the router, back, the split of list and sheet, a section that fails.
 *          The frame itself (search, head, marks) is test/test-settings-shell-browser.js;
 *          a second file, because the server allows 300 requests a minute and each
 *          suite starts its own.
 *
 * Replaces, in test-settings-navigation.js: "settings reuse the authenticated
 * router user instead of blocking on auth.me", "der Settings-Controller rendert
 * ohne gespeichertes Ziel die Uebersicht", the controller part of "Zurueck aus
 * einem Einstellungsblatt fuehrt auf die Uebersicht, nicht zurueck ins Blatt",
 * "the live Settings controller contains no page-specific endpoint strings",
 * "the Settings controller delegates to the shell instead of rendering tab
 * panels", "the Settings controller forces a full shell render when the locale
 * changes", "die Wurzel ist in jeder Breite EINE gruppierte Liste, die
 * Bereichsebene gibt es nicht mehr", the controller part of "S2: der Controller
 * leitet Alt-Adressen samt Abschnitt und Parametern um", the shell part of "S1:
 * ein Modul geht nur in Aktive Module an und aus - die Modulblaetter zeigen den
 * Zustand" and "S3: Liste + Detail ab der Split-Schwelle aus tokens.css, erstes
 * Blatt per replaceState, mobil nie"; in test-frontend-audit.js "settings shell
 * marks and focuses the active page" and "settings retry focus only moves to a
 * connected replacement button after retry failure".
 *
 * Dependencies: test/settings-harness.js, test/document-guards-harness.js
 */

import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './document-guards-harness.js';
import { DESKTOP, NARROW, SHORT, openSettingsPage, restBelowHead, tokenValue } from './settings-harness.js';

// The page-side `import(path)` calls are browser URLs, but test:db-isolation
// cannot tell them from a Node import that might reach server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {Awaited<ReturnType<typeof openSettingsPage>>} */
let settings;
/** The same page on a phone, where the root is the list (below the split threshold). */
/** @type {Awaited<ReturnType<typeof openSettingsPage>>} */
let phone;

/** `--test-timeout` ends a case, not a hook: a page that hangs must not hold the job. */
const HOOK = { timeout: 60_000 };

before(async () => {
  harness = await startHarness();
  settings = await openSettingsPage(harness, { device: 'desktop' });
  phone = await openSettingsPage(harness, { device: 'mobile' });
}, { timeout: 120_000 });

afterEach(async () => {
  for (const frame of [settings, phone]) {
    await frame.clear();
    assert.deepEqual(frame.takeErrors(), [], 'the page reported errors');
  }
}, HOOK);

// The pages go with their browser: closing one that hangs would wait without an end.
after(async () => { await harness?.close(); }, HOOK);

const NAV = '.settings-shell__navigation';
const SHEET = '/settings/personal/appearance';
/** Long, a module with two scopes and its own mark. */
const LONG_SHEET = '/settings/modules/calendar';
/** A module sheet with a section for me and one for the household. */
const MIXED_SHEET = '/settings/modules/tasks';
/** A sheet of the modules area (which members see) that only an admin may open. */
const ADMIN_ONLY_SHEET = '/settings/modules/active';
const OVERVIEW_OF_MODULES = '/settings?view=domain&domain=modules';
const ACCOUNT_SHEET = '/settings/personal/account';

/** Where the page stands: the address, the history entry and what is drawn. */
/** @param {Awaited<ReturnType<typeof openSettingsPage>>} frame */
function place(frame) {
  return frame.page.evaluate(() => ({
    address: location.pathname + location.search,
    state: history.state,
    entries: history.length,
    overview: Boolean(document.querySelector('.settings-overview')),
    sheet: document.querySelector('.settings-leaf-header h1')?.textContent?.trim() ?? null,
  }));
}

test('the root asks the server for nothing, a sheet only for its own', async () => {
  await phone.draw('/settings', { waitFor: '.settings-overview' });
  assert.deepEqual(await phone.reads(), [], 'neither the account the router already has nor what a sheet needs');
  await phone.clear();
  await phone.draw(ACCOUNT_SHEET, { waitFor: '.settings-leaf' });
  const reads = await phone.reads();
  assert.ok(reads.length > 0, 'a sheet reads what it shows');
  await phone.clear();

  await phone.draw('/settings', { user: null, waitFor: '.settings-overview' });
  assert.deepEqual(await phone.reads(), ['GET /api/v1/auth/me'], 'without an account from the router the page asks for it');
  assert.ok((await phone.query(`.settings-overview a[href="${ADMIN_ONLY_SHEET}"]`)).length === 1, 'and draws by it');
});

test('the root opens the sheet of the last visit, and the list where the address or the entry says so', async () => {
  await phone.draw('/settings', { waitFor: '.settings-overview' });
  assert.deepEqual(await phone.navigated(), [], 'on the first visit the list');
  assert.equal((await place(phone)).sheet, null);

  await phone.draw(SHEET, { waitFor: '.settings-leaf' });
  await phone.draw('/settings', { waitFor: null });
  assert.deepEqual(await phone.navigated(), [[SHEET, false]], 'then the last sheet, without a new entry');
  assert.equal((await place(phone)).address, SHEET);

  for (const address of ['/settings?view=domains', '/settings?view=domain&domain=modules', '/settings?view=domain&domain=nonsense']) {
    await phone.draw(address, { waitFor: '.settings-overview' });
    assert.deepEqual(await phone.navigated(), [], `${address} asks for the list`);
  }
});

test('back from a sheet leads to the list, also when that entry is drawn anew', async () => {
  await phone.draw(SHEET, { waitFor: '.settings-leaf' });
  assert.equal(await phone.update('/settings'), true, 'inside the settings the list comes softly');
  const back = await place(phone);
  assert.ok(back.overview && back.sheet === null, 'the list, not the sheet of the last visit');
  assert.deepEqual(await phone.navigated(), []);

  // A reload or a way back from another module finds this entry again.
  assert.equal(back.state.path, '/settings', 'the entry keeps what the router wrote');
  await phone.draw('/settings', { state: back.state, waitFor: '.settings-overview' });
  assert.deepEqual(await phone.navigated(), [], 'an entry that showed the list shows it again');
  await phone.draw('/settings', { state: { path: '/settings' }, waitFor: null });
  assert.deepEqual(await phone.navigated(), [[SHEET, false]], 'any other entry opens the last sheet');

  await phone.clear();
  await phone.draw('/settings', { waitFor: '.settings-overview' });
  const full = (await place(phone)).state;
  await phone.draw(SHEET, { waitFor: '.settings-leaf' });
  await phone.draw('/settings', { state: full, waitFor: '.settings-overview' });
  assert.deepEqual(await phone.navigated(), [], 'the list of a full render leaves the same mark');
});

test('the answer of a calendar login leads to the sheet that shows it', async () => {
  const target = '/settings/modules/calendar-sync?section=sync-calendar&sync_ok=google';
  await phone.draw('/settings?sync_ok=google', { waitFor: null });
  assert.deepEqual(await phone.navigated(), [[target, false]]);
  assert.deepEqual(await place(phone).then(({ address, state }) => ({ address, state })), { address: target, state: { path: target } });
  await phone.draw('/settings?sync_error=denied', { waitFor: null });
  assert.deepEqual(await phone.navigated(), [['/settings/modules/calendar-sync?section=sync-calendar&sync_error=denied', false]]);
  await phone.clear();

  // Softly the page cannot redirect: it hands the address back to the router.
  await phone.draw(SHEET, { waitFor: '.settings-leaf' });
  assert.equal(await phone.update('/settings?sync_ok=google'), false);
  assert.equal(await phone.update('/settings/sync/calendar'), false, 'nor for an address from before');
  assert.equal(await phone.update(ACCOUNT_SHEET), true, 'a sheet of today it draws itself');
});

test('a member who opens a household sheet lands on the own account', async () => {
  await phone.draw(ADMIN_ONLY_SHEET, { role: 'member', waitFor: null });
  assert.deepEqual(await phone.navigated(), [[ACCOUNT_SHEET, false]]);
  assert.equal((await place(phone)).sheet, null, 'nothing of the sheet was drawn');
  await phone.clear();
  await phone.draw(ADMIN_ONLY_SHEET, { waitFor: '.settings-leaf' });
  assert.deepEqual(await phone.navigated(), [], 'the admin sees it');
  assert.equal((await place(phone)).sheet, 'Aktive Module');
});

test('a change between sheets keeps the frame, a change of the language draws it anew', async () => {
  const words = () => settings.page.evaluate(() => ({
    same: /** @type {any} */ (window).__frame === document.querySelector('.settings-shell__navigation'),
    group: document.querySelector('.settings-shell__navigation-group:last-of-type h2, .settings-shell__navigation-group h2')?.textContent?.trim(),
    head: document.querySelector('.settings-toolbar__module-name')?.textContent?.trim() ?? document.querySelector('.page-toolbar h1')?.textContent?.trim(),
  }));
  const keep = () => settings.page.evaluate(() => { /** @type {any} */ (window).__frame = document.querySelector('.settings-shell__navigation'); });
  const speak = (/** @type {string} */ locale) => settings.page.evaluate(async (path, to) => { await (await import(path)).setLocale(to); }, '/i18n.js', locale);
  await settings.draw(SHEET, { waitFor: '.settings-leaf' });
  const german = await words();
  assert.equal(german.head, 'Einstellungen');
  await keep();
  await settings.update(ACCOUNT_SHEET);
  assert.ok((await words()).same, 'the sidebar stands');
  try {
    await speak('en');
    assert.equal(await settings.update(SHEET), true);
    const english = await words();
    assert.equal(english.same, false, 'the sidebar is drawn anew');
    assert.equal(english.head, 'Settings');
    assert.notEqual(english.group, german.group, 'in the new language');
    await keep();
    await settings.update(ACCOUNT_SHEET);
    assert.ok((await words()).same, 'once, then it stands again');

    await speak('de');
    await settings.page.setViewport(NARROW);
    assert.equal(await settings.update('/settings?view=domains'), true);
    const back = await words();
    assert.equal(back.same, false, 'also on the way to the list');
    assert.deepEqual([back.group, back.head], [german.group, 'Einstellungen']);
  } finally {
    await speak('de');
    await settings.page.setViewport(DESKTOP);
  }
});

test('the root is one list of all sheets by area, and an address with an area scrolls to it', async () => {
  const read = (/** @type {Awaited<ReturnType<typeof openSettingsPage>>} */ frame) => frame.page.evaluate(() => ({
    areas: [...document.querySelectorAll('.settings-overview section')].filter((el) => !(/** @type {HTMLElement} */ (el).hidden)).map((el) => ({
      name: el.querySelector('h2')?.textContent?.trim(), rows: el.querySelectorAll('a').length,
      top: el.getBoundingClientRect().top,
    })),
    scrolled: window.scrollY,
  }));
  await phone.draw('/settings', { waitFor: '.settings-overview' });
  const plain = await read(phone);
  assert.deepEqual(plain.areas.map((area) => area.name), ['Konto', 'Haushalt', 'Module']);
  assert.ok(plain.areas.every((area) => area.rows > 0));
  assert.equal(plain.scrolled, 0);
  assert.ok(plain.areas[2].top > 700, 'the case is real: the last area is out of view');

  // From a sheet and softly: the router puts the scroll port back to the top after update().
  await phone.draw(SHEET, { waitFor: '.settings-leaf' });
  await phone.update(OVERVIEW_OF_MODULES);
  const rest = await restBelowHead(phone, '#settings-domain-modules');
  const jumped = await read(phone);
  assert.deepEqual(jumped.areas.map(({ name, rows }) => ({ name, rows })), plain.areas.map(({ name, rows }) => ({ name, rows })), 'the whole list, no page in between');
  assert.ok(jumped.scrolled > 0);
  assert.ok(rest.top >= rest.head && rest.top < rest.head + 60, `the area starts right below the head (top ${rest.top}, head ${rest.head})`);
});

test('a row of the root is a full target with its mark, and on a phone without the description', async () => {
  const row = (/** @type {Awaited<ReturnType<typeof openSettingsPage>>} */ frame) => frame.page.$eval(`.settings-overview a[href="${ACCOUNT_SHEET}"]`, (el) => {
    const mark = /** @type {HTMLElement} */ (el.querySelector('.vivid-mark'));
    const line = /** @type {HTMLElement} */ (el.querySelector('.settings-overview__row-description'));
    return { height: el.getBoundingClientRect().height, mark: `${mark.getBoundingClientRect().width}px`, line: line.textContent?.trim() ?? '', lineShown: line.getClientRects().length > 0 };
  });
  await phone.draw('/settings', { waitFor: '.settings-overview' });
  const small = await row(phone);
  assert.ok(small.height >= parseFloat(await tokenValue(phone, 'width', '--target-base')), 'a full target');
  assert.equal(small.mark, await tokenValue(phone, 'width', '--target-sm'));
  assert.equal(small.lineShown, false);
  try {
    await settings.page.setViewport(NARROW);
    await settings.draw('/settings', { waitFor: '.settings-overview' });
    const wide = await row(settings);
    assert.ok(wide.lineShown && wide.line.length > 10, 'where there is room the row says what is in the sheet');
  } finally {
    await settings.page.setViewport(DESKTOP);
  }
});

/** What a module sheet says about its module, and the scopes it names. */
/** @param {string} sheet @param {Parameters<typeof settings.draw>[1]} opts */
async function moduleHead(sheet, opts = {}) {
  await phone.draw(sheet, { waitFor: '.settings-leaf', ...opts });
  const seen = await phone.page.evaluate(() => {
    const status = document.querySelector('.settings-sheet-status');
    return {
      state: status?.querySelector('p')?.textContent?.trim() ?? null,
      icon: /** @type {HTMLElement | null} */ (status?.querySelector('p [data-lucide]'))?.dataset.lucide ?? null,
      way: status?.querySelector('a')?.getAttribute('href') ?? null,
      scopes: [...document.querySelectorAll('.settings-leaf section[aria-labelledby]')]
        .map((el) => document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent?.trim())
        .filter((name) => name === 'Für mich' || name === 'Für den Haushalt'),
    };
  });
  await phone.clear();
  return seen;
}

test('a module sheet says whether its module is on; only the admin gets the way to the switch', async () => {
  const on = 'Aufgaben ist für den Haushalt eingeschaltet.';
  const off = 'Aufgaben ist für den Haushalt ausgeschaltet.';
  const admin = await moduleHead(MIXED_SHEET);
  assert.deepEqual([admin.state, admin.way], [on, ADMIN_ONLY_SHEET]);
  const adminOff = await moduleHead(MIXED_SHEET, { disabledModules: ['tasks'] });
  assert.deepEqual([adminOff.state, adminOff.way], [off, ADMIN_ONLY_SHEET]);
  assert.notEqual(admin.icon, adminOff.icon, 'the sign follows');
  const member = await moduleHead(MIXED_SHEET, { role: 'member' });
  assert.deepEqual([member.state, member.way], [on, null], 'a member reads the state, without a way');

  // The kitchen is four modules: on as long as one of them is.
  const KITCHEN = '/settings/modules/kitchen';
  assert.match((await moduleHead(KITCHEN, { disabledModules: ['meals', 'recipes', 'shopping'] })).state ?? '', /eingeschaltet/);
  assert.match((await moduleHead(KITCHEN, { disabledModules: ['meals', 'recipes', 'shopping', 'pantry'] })).state ?? '', /ausgeschaltet/);

  // No line where nothing can be off, or where another sheet of the module says it.
  for (const sheet of [ACCOUNT_SHEET, '/settings/modules/overview', '/settings/modules/calendar-sync']) {
    assert.equal((await moduleHead(sheet)).state, null, sheet);
  }
  assert.match((await moduleHead(LONG_SHEET)).state ?? '', /^Kalender ist/, 'the calendar says it on its own sheet');
});

test('a sheet names its scopes only where there are two', async () => {
  assert.deepEqual((await moduleHead(MIXED_SHEET)).scopes, ['Für mich', 'Für den Haushalt'], 'the own first');
  assert.deepEqual((await moduleHead(MIXED_SHEET, { role: 'member' })).scopes, [], 'a member has only the own');
  assert.deepEqual((await moduleHead('/settings/modules/rewards')).scopes, [], 'all for the household');
});

test('the sidebar marks the open sheet as the current page, and the mark moves with a change', async () => {
  const current = () => settings.page.evaluate((nav) => [...document.querySelectorAll(`${nav} [aria-current]`)]
    .map((el) => [el.getAttribute('href'), el.getAttribute('aria-current')]), NAV);
  await settings.draw(SHEET, { waitFor: '.settings-leaf' });
  assert.deepEqual(await current(), [[SHEET, 'page']]);
  await settings.update(LONG_SHEET);
  assert.deepEqual(await current(), [[LONG_SHEET, 'page']], 'one mark, on the sheet that stands');
});

test('the focus follows a change made in the settings, and stays where it was without one', async () => {
  const focus = () => settings.page.evaluate(() => {
    const el = /** @type {HTMLElement} */ (document.activeElement);
    return { tag: el.tagName.toLowerCase(), id: el.id, text: el.tagName === 'H1' ? el.textContent?.trim() : null, scrolled: Math.round(window.scrollY) };
  });
  const frames = () => settings.page.evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); }));
  await settings.page.evaluate(() => {
    const outside = document.createElement('button');
    outside.id = 'outside-the-frame';
    document.getElementById('component-root')?.before(outside);
    outside.focus();
  });
  try {
    await settings.draw(SHEET, { waitFor: '.settings-leaf' });
    await frames();
    assert.equal((await focus()).id, 'outside-the-frame', 'a sheet that opens takes the focus from nobody');
    await settings.update(LONG_SHEET);
    await frames();
    assert.equal((await focus()).id, 'outside-the-frame');

    await settings.page.focus(`${NAV} a[href="${ACCOUNT_SHEET}"]`);
    await settings.update(ACCOUNT_SHEET);
    await frames();
    const after = await focus();
    assert.deepEqual([after.tag, after.text], ['h1', 'Konto'], 'a change from the sidebar ends at the heading of the sheet');

    // On the way back the router restores the height the sheet was left at.
    await settings.page.focus(`${NAV} a[href="${LONG_SHEET}"]`);
    await settings.update(LONG_SHEET, { scrollTo: 700 });
    await frames();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const restored = await focus();
    assert.deepEqual([restored.text, restored.scrolled], ['Kalender', 700], 'the focus does not pull the page back up to the heading');
  } finally {
    await settings.page.evaluate(() => document.getElementById('outside-the-frame')?.remove());
  }
});

// The split --------------------------------------------------------------------

/** The width from which list and sheet stand side by side, as tokens.css says it, in px. */
async function splitWidth() {
  return settings.page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    return parseFloat(style.getPropertyValue('--layout-split-threshold')) * parseFloat(style.fontSize);
  });
}

test('list and sheet stand side by side from the width tokens.css names, below it one of them', async () => {
  const width = await splitWidth();
  assert.ok(width > 700, 'the token is a width');
  const both = () => settings.page.evaluate((nav) => {
    const list = /** @type {HTMLElement} */ (document.querySelector(nav));
    const sheet = /** @type {HTMLElement} */ (document.getElementById('settings-sheet'));
    return { list: list.getClientRects().length > 0, beside: list.getBoundingClientRect().right <= sheet.getBoundingClientRect().left };
  }, NAV);
  try {
    await settings.page.setViewport({ ...DESKTOP, width });
    await settings.draw(SHEET, { waitFor: '.settings-leaf' });
    assert.deepEqual(await both(), { list: true, beside: true });
    await settings.page.setViewport({ ...DESKTOP, width: width - 1 });
    await settings.page.waitForFunction((nav) => document.querySelector(nav)?.getClientRects().length === 0, { polling: 50, timeout: 3000 }, NAV).catch(() => {});
    assert.equal((await both()).list, false, 'one pixel less: the sheet alone');

    await settings.page.setViewport({ ...DESKTOP, width: 1900 });
    const read = await settings.page.$eval('#settings-sheet', (el) => el.getBoundingClientRect().width);
    assert.equal(`${read}px`, await tokenValue(settings, 'width', '--layout-reading'), 'however wide the window, the sheet keeps a width to read');
  } finally {
    await settings.page.setViewport(DESKTOP);
  }
});

test('beside the list the root opens the first sheet in its own entry; on a phone it stays the list', async () => {
  const before = await settings.page.evaluate(() => history.length);
  await settings.draw('/settings', { state: { path: '/settings', scrollKey: 'k1' }, waitFor: '.settings-leaf' });
  const first = await place(settings);
  assert.deepEqual([first.address, first.sheet], [ACCOUNT_SHEET, 'Konto']);
  assert.deepEqual(first.state, { path: ACCOUNT_SHEET, scrollKey: 'k1' }, 'the entry goes on with the sheet and keeps the rest');
  assert.equal(first.entries, before, 'no second entry');
  assert.deepEqual(await settings.navigated(), [], 'and nothing asked of the router');
  assert.equal(await settings.page.evaluate(() => document.activeElement === document.body), true, 'nor the focus taken');
  await settings.clear();

  await settings.draw(OVERVIEW_OF_MODULES, { waitFor: '.settings-leaf' });
  assert.equal((await place(settings)).address, ADMIN_ONLY_SHEET, 'with an area: its first sheet');
  await settings.clear();
  await settings.draw(LONG_SHEET, { waitFor: '.settings-leaf' });
  assert.equal((await place(settings)).address, LONG_SHEET, 'a sheet in the address comes first');

  await phone.draw('/settings', { waitFor: '.settings-overview' });
  assert.deepEqual([(await place(phone)).address, (await place(phone)).sheet], ['/settings', null]);
});

test('when the window grows past the split, the list moves aside and a sheet opens; an open sheet stays', async () => {
  try {
    await settings.page.setViewport(NARROW);
    await settings.draw(OVERVIEW_OF_MODULES, { waitFor: '.settings-overview' });
    assert.equal((await place(settings)).sheet, null);
    await settings.page.setViewport(DESKTOP);
    await settings.page.waitForSelector('.settings-leaf', { timeout: 3000 }).catch(() => {});
    const grown = await place(settings);
    assert.deepEqual([grown.address, grown.overview], [ADMIN_ONLY_SHEET, false], 'the first sheet of the area');
    await settings.clear();

    await settings.page.setViewport(NARROW);
    // Over the list: only then the page watches its width.
    await settings.draw('/settings', { waitFor: '.settings-overview' });
    await settings.update(LONG_SHEET);
    await settings.page.setViewport(DESKTOP);
    await settings.page.waitForFunction((nav) => (document.querySelector(nav)?.getClientRects().length ?? 0) > 0, { polling: 50, timeout: 3000 }, NAV);
    // What watches the width runs in the frame that lays the page out, and writes the address there.
    await settings.page.evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); }));
    assert.equal((await place(settings)).address, LONG_SHEET);
  } finally {
    await settings.page.setViewport(DESKTOP);
  }
});

test('the sidebar sticks below the head and ends above what the shell keeps at the bottom', async () => {
  const box = () => settings.page.evaluate((nav) => {
    const list = /** @type {HTMLElement} */ (document.querySelector(nav)).getBoundingClientRect();
    return { top: list.top, bottom: list.bottom, head: /** @type {HTMLElement} */ (document.querySelector('.page-toolbar')).getBoundingClientRect().bottom, window: window.innerHeight, scrolled: window.scrollY };
  }, NAV);
  const scrollDown = async () => {
    await settings.page.evaluate(() => window.scrollTo({ top: 900, behavior: 'instant' }));
    await settings.page.waitForFunction(() => window.scrollY > 800, { polling: 50, timeout: 3000 });
  };
  try {
    await settings.page.setViewport(SHORT);
    await settings.draw(LONG_SHEET, { waitFor: '.settings-leaf' });
    await scrollDown();
    const plain = await box();
    assert.ok(plain.scrolled > 800 && plain.head > 40, 'the case is real: scrolled, under a head that sticks');
    assert.ok(plain.top >= plain.head, `below the head (top ${plain.top}, head ${plain.head})`);
    assert.ok(plain.bottom <= plain.window, `inside the window (bottom ${plain.bottom})`);
    // The install banner of the shell (public/styles/layout.css --shell-tail).
    await settings.page.evaluate(() => document.documentElement.style.setProperty('--shell-tail', '90px'));
    const tail = await box();
    assert.ok(tail.bottom <= tail.window - 90, `above the banner (bottom ${tail.bottom})`);
    // The list scrolls for itself: its last entry can be reached.
    const reach = await settings.page.$eval(NAV, (el) => ({ longer: el.scrollHeight > el.clientHeight + 100, scrolls: ['auto', 'scroll'].includes(getComputedStyle(el).overflowY) }));
    assert.deepEqual(reach, { longer: true, scrolls: true });
  } finally {
    await settings.page.evaluate(() => document.documentElement.style.removeProperty('--shell-tail'));
    await settings.page.setViewport(DESKTOP);
  }
});

// A list that could not be read ------------------------------------------------

const DISPLAYS_SHEET = '/settings/admin/displays';
const DISPLAYS = '/api/v1/displays';

/** What the list of wall tablets says: why it is missing, that there is none, or which ones there are. */
/** @param {Awaited<ReturnType<typeof openSettingsPage>>} frame */
function displayList(frame) {
  return frame.page.evaluate(() => {
    const list = /** @type {HTMLElement} */ (document.querySelector('#display-list'));
    return {
      items: [...list.children].map((el) => el.localName),
      failure: list.querySelector('.settings-retry-state [role="alert"]')?.textContent ?? null,
      retries: list.querySelectorAll('.settings-retry-state button').length,
      empty: list.querySelector(':scope > .form-hint')?.textContent ?? null,
      names: [...list.querySelectorAll('.settings-card__title')].map((el) => el.textContent),
    };
  });
}

test('wall tablets that could not be read show the failure and a retry, not that there are none', async () => {
  settings.stub('GET', DISPLAYS, { error: 'Internal server error.', code: 500 }, 500);
  await settings.draw(DISPLAYS_SHEET, { waitFor: '#display-list > li' });
  const failed = await displayList(settings);
  assert.equal(failed.empty, null, 'nobody knows yet whether there is one');
  assert.match(failed.failure ?? '', /Server/, 'the sentence of the cause');
  assert.deepEqual([failed.items, failed.retries, failed.names], [['li'], 1, []], 'one entry of the list, with its button');

  // Still failing: the same state again, on a new button.
  await settings.page.evaluate(() => { /** @type {any} */ (window).__button = document.querySelector('#display-list button'); });
  await settings.page.click('#display-list .settings-retry-state button');
  await settings.page.waitForFunction(() => {
    const button = document.querySelector('#display-list .settings-retry-state button');
    return button && /** @type {any} */ (window).__button !== button;
  }, { polling: 50, timeout: 5000 });
  assert.deepEqual(await displayList(settings), failed);

  settings.stub('GET', DISPLAYS, { data: [{ id: 7, display_name: 'Flur', show_screensaver: false, device_settings: null, devices: [] }], area_modules: ['calendar'] });
  await settings.page.click('#display-list .settings-retry-state button');
  await settings.page.waitForSelector('#display-list [data-display="7"]', { timeout: 5000 });
  assert.deepEqual(await displayList(settings), { items: ['li'], failure: null, retries: 0, empty: null, names: ['Flur'] });
  const errors = settings.takeErrors();
  assert.ok(errors.every((line) => /status of 500/.test(line)), errors.join('\n'));
});

test('a 200 that is not the answer of the server is no empty list of wall tablets either', async () => {
  // The login page of a proxy: `stubScript` sends its source as it is, not as JSON.
  settings.components.stubScript(DISPLAYS, '<!doctype html><title>Sign in</title>');
  await settings.draw(DISPLAYS_SHEET, { waitFor: '#display-list > li' });
  const list = await displayList(settings);
  assert.deepEqual([list.empty, list.failure !== null, list.retries], [null, true, 1]);
});

test('a household without a wall tablet is not a failure: the list says so', async () => {
  settings.stub('GET', DISPLAYS, { data: [], area_modules: ['calendar'] });
  await settings.draw(DISPLAYS_SHEET, { waitFor: '#display-list > li' });
  const list = await displayList(settings);
  assert.deepEqual([list.failure, list.retries], [null, 0]);
  assert.match(list.empty ?? '', /Noch kein Wandtablett/);
});

// A section that fails ----------------------------------------------------------

test('a section that fails says so in its place and leaves the others alone; a retry that fails again keeps the focus', async () => {
  // One of the three sections of this sheet needs it and does not catch the failure itself.
  const LOAD = '/api/v1/preferences';
  const THREE_SECTIONS = '/settings/modules/schedule';
  const state = () => settings.page.evaluate(() => {
    const failed = [...document.querySelectorAll('.settings-retry-state')];
    const button = failed[0]?.querySelector('button');
    return {
      failed: failed.length, text: failed[0]?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
      focused: Boolean(button) && document.activeElement === button, first: /** @type {any} */ (window).__button === button,
      standing: [...document.querySelectorAll('.settings-sheet-section')].filter((el) => !el.querySelector('.settings-retry-state') && (el.textContent ?? '').trim().length > 0).length,
    };
  });
  // A section is emptied first and drawn when its answer is there: between the two
  // neither the message nor its content stands. So the case waits for what it counts.
  const settled = async (/** @type {number} */ failing, /** @type {number} */ standing) => {
    let now = await state();
    for (let tries = 0; (now.failed !== failing || now.standing !== standing) && tries < 100; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      now = await state();
    }
    return now;
  };
  const real = await settings.page.evaluate((path) => fetch(path).then((answer) => answer.json()), LOAD);
  settings.stub('GET', LOAD, { error: 'no' }, 500);
  // The failure comes after the sheet stopped waiting: only then its section
  // shows already, and a button in it could take the focus.
  await settings.hold(LOAD);
  await settings.draw(THREE_SECTIONS, { waitFor: '.settings-leaf' });
  assert.ok(await settings.heldCount() > 0, 'the case is real: the section still loads');
  await settings.release();
  await settled(1, 2);
  await settings.page.evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); }));
  const failed = await state();
  assert.match(failed.text ?? '', /konnten nicht geladen werden.*Erneut versuchen/);
  assert.deepEqual([failed.failed, failed.standing], [1, 2], 'one of three sections');
  assert.equal(failed.focused, false, 'the first failure takes no focus');

  await settings.page.evaluate(() => { /** @type {any} */ (window).__button = document.querySelector('.settings-retry-state button'); });
  await settings.page.click('.settings-retry-state button');
  await settings.page.waitForFunction(() => {
    const button = document.querySelector('.settings-retry-state button');
    return button && /** @type {any} */ (window).__button !== button && document.activeElement === button;
  }, { polling: 50, timeout: 3000 }).catch(() => {});
  const again = await state();
  assert.equal(again.first, false, 'the case is real: a new button stands');
  assert.ok(again.focused, 'and has the focus');

  settings.stub('GET', LOAD, real);
  await settings.page.click('.settings-retry-state button');
  const well = await settled(0, 3);
  assert.deepEqual([well.failed, well.standing], [0, 3], 'the answer takes the place of the message');
  // The frame reports each failure with its section, and nothing else.
  const errors = settings.takeErrors();
  assert.equal(errors.filter((line) => line.includes('Failed to render')).length, 2);
  assert.ok(errors.every((line) => /status of 500|\[Settings\] Failed to render options-schedule/.test(line)), errors.join('\n'));
});

// A sheet whose form would overwrite what it could not read ----------------------

const EMAIL_SHEET = '/settings/admin/email';
const EMAIL_CONFIG = '/api/v1/email/config';

/** What the mail sheet shows: the failure or the form, and what could be saved. */
/** @param {Awaited<ReturnType<typeof openSettingsPage>>} frame */
function mailSheet(frame) {
  return frame.page.evaluate(() => {
    const leaf = document.querySelector('.settings-leaf');
    return {
      failure: leaf?.querySelector('.settings-retry-state [role="alert"]')?.textContent ?? null,
      forms: leaf?.querySelectorAll('form, input, select').length ?? -1,
      saving: leaf?.querySelectorAll('#email-save, #email-test, button[type="submit"]').length ?? -1,
      values: Object.fromEntries(['host', 'port', 'secure', 'user', 'fromAddress', 'fromName']
        .map((name) => [name, /** @type {HTMLInputElement | null} */ (leaf?.querySelector(`#email-form [name="${name}"]`))?.value ?? null])),
    };
  });
}

test('mail settings that could not be read show the failure and a retry, never a form to save over them', async () => {
  settings.stub('GET', EMAIL_CONFIG, { error: 'Internal server error.', code: 500 }, 500);
  await settings.draw(EMAIL_SHEET, { waitFor: '.settings-leaf :is(.settings-retry-state, #email-form)' });
  const failed = await mailSheet(settings);
  assert.deepEqual([failed.forms, failed.saving], [0, 0], 'no field and nothing to save or test with');
  assert.match(failed.failure ?? '', /Server/, 'the sentence of the cause');

  // Still failing: the same state again, on a new button.
  await settings.page.evaluate(() => { /** @type {any} */ (window).__button = document.querySelector('.settings-retry-state button'); });
  await settings.page.click('.settings-retry-state button');
  await settings.page.waitForFunction(() => {
    const button = document.querySelector('.settings-retry-state button');
    return button && /** @type {any} */ (window).__button !== button;
  }, { polling: 50, timeout: 5000 });
  const again = await mailSheet(settings);
  assert.deepEqual([again.forms, again.saving], [0, 0]);

  settings.stub('GET', EMAIL_CONFIG, { data: {
    host: 'smtp.example.org', port: 465, secure: 'ssl', user: 'mailer',
    fromAddress: 'home@example.org', fromName: 'Home', passwordSet: true, envControlled: { host: true },
  } });
  await settings.page.click('.settings-retry-state button');
  await settings.page.waitForSelector('#email-form', { timeout: 5000 });
  const read = await mailSheet(settings);
  assert.equal(read.failure, null);
  assert.equal(read.saving, 2);
  assert.deepEqual(read.values, {
    host: 'smtp.example.org', port: '465', secure: 'ssl', user: 'mailer',
    fromAddress: 'home@example.org', fromName: 'Home',
  });
  const locks = await settings.page.evaluate(() => ['host', 'port'].map((name) => {
    const field = /** @type {HTMLInputElement} */ (document.querySelector(`#email-form [name="${name}"]`));
    const hint = /** @type {HTMLElement} */ (document.querySelector(`#email-form [data-env-hint="${name}"]`));
    return [name, field.disabled, field.readOnly, !hint.hidden];
  }));
  assert.deepEqual(locks, [['host', true, true, true], ['port', false, false, false]], 'the field the environment sets is locked and says why');
  const errors = settings.takeErrors();
  assert.ok(errors.every((line) => /status of 500/.test(line)), errors.join('\n'));
});

test('a 200 that is not the answer of the server is a failure too', async () => {
  const draw = async () => {
    await settings.draw(EMAIL_SHEET, { waitFor: '.settings-leaf :is(.settings-retry-state, #email-form)' });
    const sheet = await mailSheet(settings);
    return { failed: sheet.failure !== null, forms: sheet.forms, saving: sheet.saving };
  };
  const failure = { failed: true, forms: 0, saving: 0 };

  // The login page of a proxy: `stubScript` sends its source as it is, not as JSON.
  settings.components.stubScript(EMAIL_CONFIG, '<!doctype html><title>Sign in</title>');
  assert.deepEqual(await draw(), failure, 'a body that is not JSON');
  settings.stub('GET', EMAIL_CONFIG, {});
  assert.deepEqual(await draw(), failure, 'JSON without `data`');
});

test('mail that was never set up is not a failure: the empty form stands', async () => {
  await settings.draw(EMAIL_SHEET, { waitFor: '.settings-leaf #email-form' });
  const sheet = await mailSheet(settings);
  assert.equal(sheet.failure, null);
  assert.equal(sheet.saving, 2);
  assert.deepEqual([sheet.values.host, sheet.values.port, sheet.values.fromAddress], ['', '587', '']);
});

const CALENDAR_SYNC_SHEET = '/settings/modules/calendar-sync?section=sync-calendar';
const CALENDAR_API = '/api/v1/calendar';
const OUTLOOK_ACCOUNT = { id: 5, name: 'Work', email: 'work@example.org', lastSync: '2026-12-23T08:00:00Z', calendars: [] };

/**
 * The actions of the sheet that draw it again: the request, the button, and
 * whether a question comes first (#3626).
 * @type {Array<{ name: string, request: [string, string], button: string, asks?: boolean, appleConnected?: boolean }>}
 */
const REDRAWING_ACTIONS = [
  { name: 'Apple connect', request: ['POST', '/apple/connect'], button: '#apple-connect-btn', appleConnected: false },
  { name: 'Apple disconnect', request: ['DELETE', '/apple/disconnect'], button: '#sync-provider-apple-panel .btn--danger-outline', asks: true },
  { name: 'Google disconnect', request: ['DELETE', '/google/disconnect'], button: '#sync-provider-google-panel .btn--danger-outline', asks: true },
  { name: 'Outlook sync', request: ['POST', '/outlook/sync'], button: '#sync-provider-outlook-panel button.btn--secondary' },
  { name: 'Outlook refresh calendars', request: ['GET', '/outlook/accounts/5/calendars'], button: '#sync-provider-outlook-panel button.btn--ghost' },
  { name: 'Outlook disconnect', request: ['DELETE', '/outlook/accounts/5'], button: '#sync-provider-outlook-panel .btn--danger-outline', asks: true },
];

/**
 * Starts the action, holds its answer back until the address is `address`, and
 * returns the messages and the ways the sheet asked for afterwards.
 * @param {(typeof REDRAWING_ACTIONS)[number]} action @param {string} address
 */
async function answerAt({ request: [method, path], button, asks, appleConnected = true }, address) {
  settings.stub('GET', `${CALENDAR_API}/google/status`, { configured: true, connected: true });
  settings.stub('GET', `${CALENDAR_API}/apple/status`, { configured: appleConnected, connected: appleConnected });
  settings.stub('GET', `${CALENDAR_API}/outlook/status`, { data: { configured: true, accounts: [OUTLOOK_ACCOUNT] } });
  settings.stub('GET', `${CALENDAR_API}/google/calendars`, { data: [] });
  settings.stub('GET', `${CALENDAR_API}/outlook/accounts/5/calendars`, { data: [] });
  settings.stub(method, CALENDAR_API + path, { data: [] });
  await settings.draw(CALENDAR_SYNC_SHEET, { waitFor: '#sync-more-providers-trigger' });
  await settings.page.evaluate(() => {
    const win = /** @type {any} */ (window);
    win.__after = { ways: [], tones: [] };
    win.yuvomi = {
      navigate: (/** @type {string} */ to) => { win.__after.ways.push(to); },
      showToast: (/** @type {string} */ _message, /** @type {string} */ tone) => { win.__after.tones.push(tone); },
    };
    // Only the Apple form has fields.
    for (const [id, value] of [['apple-caldav-url', 'https://dav.example.org'], ['apple-username', 'a@example.org'], ['apple-password', 'not-a-real-one']]) {
      const field = /** @type {HTMLInputElement | null} */ (document.getElementById(id));
      if (field) field.value = value;
    }
  });
  await settings.hold(path);
  await settings.page.$eval(button, (el) => /** @type {HTMLElement} */ (el).click());
  if (asks) {
    await settings.page.waitForSelector('#confirm-modal-ok', { timeout: 5000 });
    await settings.page.$eval('#confirm-modal-ok', (el) => /** @type {HTMLElement} */ (el).click());
  }
  await settings.page.waitForFunction('window.__settingsHeld() === 1', { polling: 50, timeout: 5000 });
  await settings.page.evaluate((to) => { history.pushState(null, '', to); }, address);
  await settings.release();
  await settings.page.waitForFunction('window.__after.tones.length > 0', { polling: 50, timeout: 5000 });
  // The way comes right after the message, in the same or the next microtasks.
  return settings.page.evaluate(() => new Promise((resolve) => { setTimeout(() => resolve(/** @type {any} */ (window).__after), 50); }));
}

for (const action of REDRAWING_ACTIONS) {
  test(`${action.name}: a late answer draws the calendar sheet again only while it is open`, async () => {
    const away = await answerAt(action, '/notes');
    assert.deepEqual([away.ways, away.tones.length], [[], 1], 'on another page: the message alone');
    assert.notEqual(away.tones[0], 'danger');
    await settings.clear();
    const open = await answerAt(action, CALENDAR_SYNC_SHEET);
    assert.deepEqual([open.ways, open.tones.length], [[CALENDAR_SYNC_SHEET], 1], 'on the sheet: drawn again');
  });
}
