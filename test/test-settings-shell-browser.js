/**
 * Module: behaviour tests of the settings frame (Phase 4, R1 3a)
 * Purpose: what the frame promises - search, navigation, the sheet's head, the
 *          way between overview and sheet - checked in a real browser on the
 *          settings page of the browser-test build (test/settings-harness.js).
 *          Each case replaces a text reader that matched the shell's source;
 *          the reader it replaces is named above it. Redrawing the frame
 *          (lit-html, R1 2c) must not touch a case here: a case that has to
 *          change for a redraw tested the shape, not the behaviour.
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
/** The same frame on a phone, where the root is the list (below the split threshold). */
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

const SHEET = '/settings/personal/appearance';
const NAV = '.settings-shell__navigation';
const FIELD = '#settings-navigation-search';

/**
 * Puts `text` into the sidebar's search field as typing would and waits until
 * the frame answered: the results, or the groups back.
 * @param {string} text
 */
async function searchSidebar(text) {
  const { page } = settings;
  await page.evaluate((sel, value) => {
    const input = /** @type {HTMLInputElement} */ (/** @type {HTMLElement} */ (document.querySelector(sel)));
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, FIELD, text);
  await page.waitForFunction((nav, searching) => {
    const el = /** @type {HTMLElement} */ (document.querySelector(nav));
    if (!el) return false;
    const results = /** @type {HTMLElement} */ (el.querySelector('.settings-shell__navigation-results'));
    return searching ? results && !results.hidden : results?.hidden !== false;
  }, { polling: 50 }, NAV, Boolean(text.trim()));
}

/** What the sidebar shows right now, as plain data. */
function sidebarState() {
  return settings.page.evaluate((nav) => {
    const el = /** @type {HTMLElement} */ (document.querySelector(nav));
    const visible = (/** @type {Element | null} */ node) => Boolean(node) && !node?.closest('[hidden]');
    const status = /** @type {HTMLElement} */ (el.querySelector('[role="status"]'));
    return {
      groupsVisible: [...el.querySelectorAll('.settings-shell__navigation-group')].filter(visible).length,
      groups: el.querySelectorAll('.settings-shell__navigation-group').length,
      results: [...el.querySelectorAll('.settings-shell__navigation-results a')].filter(visible)
        .map((a) => ({ text: a.textContent.replace(/\s+/g, ' ').trim(), href: a.getAttribute('href') })),
      status: visible(status) ? status.textContent.trim() : null,
      statusRole: status?.getAttribute('role') ?? null,
      empty: visible(/** @type {HTMLElement} */ (el.querySelector('.settings-shell__navigation-empty')))
        ? /** @type {HTMLElement} */ (el.querySelector('.settings-shell__navigation-empty')).textContent.replace(/\s+/g, ' ').trim() : null,
      emptyReset: [...el.querySelectorAll('.settings-shell__navigation-empty button')].filter(visible).length,
      fields: el.querySelectorAll('input[type="search"], input.form-input').length,
    };
  }, NAV);
}

// ---------------------------------------------------------------------------
// 3a-1: search and navigation
// Replaces: test-settings-navigation.js "die Navigation laesst sich ueber alle
// Blaetter durchsuchen" (shell part; the registry part stays a Node test).
// ---------------------------------------------------------------------------

// Several cases wait for a transition or for two frames. On a page that hardly draws they
// ran into their time limits and measured something in between.
test('both pages draw frames at full pace, not only the one opened last', async (t) => {
  for (const [name, frame] of /** @type {Array<[string, typeof settings]>} */ ([['desktop', settings], ['phone', phone]])) {
    const ms = await frame.page.evaluate(() => new Promise((resolve) => {
      const start = performance.now();
      let left = 20;
      const next = () => { left -= 1; if (left) requestAnimationFrame(next); else resolve(performance.now() - start); };
      requestAnimationFrame(next);
    }));
    t.diagnostic(`${name}: 20 frames in ${Math.round(ms)} ms`);
    assert.ok(ms < 3000, `${name}: 20 frames took ${Math.round(ms)} ms`);
  }
});

test('the sidebar has the one shared search field and lists every sheet while it is empty', async () => {
  await settings.draw(SHEET, { waitFor: NAV });
  const state = await sidebarState();
  assert.equal(state.fields, 1, 'one search field, no second one next to the capsule');
  assert.ok(state.groups > 0 && state.groupsVisible === state.groups, 'every group shows while nothing is searched');
  assert.equal(state.status, null, 'no count line without a query');
  assert.equal(state.statusRole, 'status', 'the count line is a live region');
});

test('the sidebar and the root list name every sheet alike, each with a line of its own in the list', async () => {
  await settings.draw(SHEET, { waitFor: NAV });
  const sidebar = await settings.page.$$eval(`${NAV} .settings-shell__navigation-group a`, (links) =>
    links.map((a) => ({ href: a.getAttribute('href'), name: (a.textContent ?? '').replace(/\s+/g, ' ').trim() })));
  assert.deepEqual(sidebar.find((link) => link.href === SHEET), { href: SHEET, name: 'Darstellung' });
  assert.ok(sidebar.every((link) => link.name), `a sheet without a name: ${JSON.stringify(sidebar.filter((link) => !link.name))}`);

  await phone.draw('/settings', { waitFor: '.settings-overview' });
  const rows = await phone.page.$$eval('.settings-overview__section:not([hidden]) .settings-overview__row', (links) => links.map((a) => ({
    href: a.getAttribute('href'),
    name: (a.querySelector('.settings-overview__row-title')?.textContent ?? '').trim(),
    line: (a.querySelector('.settings-overview__row-description')?.textContent ?? '').trim(),
  })));
  assert.deepEqual(rows.map(({ href, name }) => ({ href, name })), sidebar, 'the same sheets by the same names, in the same order');
  assert.ok(rows.every((row) => row.line), `a sheet without a line: ${JSON.stringify(rows.filter((row) => !row.line))}`);
});

test('searching the sidebar finds an option by its own name and puts it first, with a count in the live region', async () => {
  await settings.draw(SHEET, { waitFor: NAV });
  await searchSidebar('Zeitzone');
  const state = await sidebarState();
  assert.equal(state.groupsVisible, 0, 'the groups step aside while a query stands');
  assert.ok(state.results.length > 0, 'there are hits');
  assert.match(state.results[0].text, /Zeitzone/, 'the hit named like the query comes first');
  assert.match(state.results[0].href ?? '', /^\/settings\/personal\/appearance\?option=/, 'an option hit jumps into its sheet with the option as anchor');
  assert.match(state.status ?? '', /\d/, 'the live region counts the hits');
});

// R24, G6-Einst-P3-5: "passwort" ranked the option "Passwort aendern" behind the
// sheets Konto and E-Mail, which only matched by their description.
test('the sidebar puts the hit named like the query before the hits that only match by description', async () => {
  await settings.draw(SHEET, { waitFor: NAV });
  await searchSidebar('passwort');
  const { results } = await sidebarState();
  assert.ok(results.length > 1, 'several hits');
  assert.match(results[0].text, /^Passwort ändern/, 'the option named like the query comes first');
  assert.ok(results.slice(1).some((hit) => hit.href === '/settings/personal/account'), 'the account sheet stays a hit, behind it');
});

test('searching ignores case and diacritics', async () => {
  await settings.draw(SHEET, { waitFor: NAV });
  await searchSidebar('wahrung');
  const state = await sidebarState();
  assert.ok(state.results.some((hit) => /Währung/.test(hit.text)), 'waehrung without the umlaut finds Waehrung');
});

test('a query without hits shows the app empty state with the term and a reset, and the reset brings the groups back', async () => {
  await settings.draw(SHEET, { waitFor: NAV });
  await searchSidebar('qqxyzzy');
  let state = await sidebarState();
  assert.equal(state.results.length, 0);
  assert.equal(state.status, null, 'the count line stays silent without hits');
  assert.match(state.empty ?? '', /qqxyzzy/, 'the empty state names the term');
  assert.equal(state.emptyReset, 1, 'the empty state offers a reset');

  await settings.page.click(`${NAV} .settings-shell__navigation-empty button`);
  await settings.page.waitForFunction((nav) => /** @type {HTMLElement} */ (/** @type {HTMLElement} */ (document.querySelector(nav))?.querySelector('.settings-shell__navigation-results'))?.hidden === true, {}, NAV);
  state = await sidebarState();
  assert.equal(await settings.page.$eval(FIELD, (el) => /** @type {HTMLInputElement} */ (el).value), '', 'the reset empties the field');
  assert.equal(state.groupsVisible, state.groups, 'the groups are back');
  assert.equal(state.empty, null);
});

// ---------------------------------------------------------------------------
// The root's search: the field in the shared head filters the root's list.
// Replaces: test-settings-navigation.js "die Wurzel sucht ueber das Such-Icon im
// geteilten Kopf, in jeder Breite" and the filterOverview part of "die
// Navigation laesst sich ueber alle Blaetter durchsuchen".
// ---------------------------------------------------------------------------

const ROOT_FIELD = '#settings-search';

/**
 * Puts `text` into the head's search field as typing would (on a phone the
 * field sits behind the head's search icon) and waits for the root's answer.
 * @param {Awaited<ReturnType<typeof openSettingsPage>>} frame
 * @param {string} text
 */
async function searchRoot(frame, text) {
  await frame.page.evaluate((sel, value) => {
    const input = /** @type {HTMLInputElement} */ (/** @type {HTMLElement} */ (document.querySelector(sel)));
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, ROOT_FIELD, text);
  await frame.page.waitForFunction((searching) => {
    const status = /** @type {HTMLElement} */ (document.querySelector('.settings-overview__status'));
    const empty = /** @type {HTMLElement} */ (document.querySelector('.settings-overview > .settings-overview__empty'));
    return searching ? (status && !status.hidden) || (empty && !empty.hidden) : !status || status.hidden;
  }, { polling: 50 }, Boolean(text.trim()));
}

/** What the root's list shows right now. */
/** @param {Awaited<ReturnType<typeof openSettingsPage>>} frame */
function rootState(frame) {
  return frame.page.evaluate(() => {
    const overview = /** @type {HTMLElement} */ (document.querySelector('.settings-overview'));
    const visible = (/** @type {Element | null} */ node) => Boolean(node) && !node?.closest('[hidden]');
    const sections = [...overview.querySelectorAll('.settings-overview__section')];
    const status = /** @type {HTMLElement} */ (overview.querySelector('.settings-overview__status'));
    const empty = /** @type {HTMLElement} */ (overview.querySelector(':scope > .settings-overview__empty'));
    return {
      sections: sections.length,
      sectionsVisible: sections.filter(visible).length,
      // Document order of what is visible: sheet rows and option rows alike.
      rows: [...overview.querySelectorAll('a')].filter(visible)
        .map((a) => ({ text: a.textContent.replace(/\s+/g, ' ').trim(), href: a.getAttribute('href'), option: Boolean(a.closest('.settings-overview__section--options')) })),
      status: visible(status) ? status.textContent.trim() : null,
      empty: visible(empty) ? empty.textContent.replace(/\s+/g, ' ').trim() : null,
      emptyReset: empty ? [...empty.querySelectorAll('button')].filter(visible).length : 0,
      headField: Boolean(/** @type {HTMLElement} */ (document.querySelector('.settings-shell-header ' + '#settings-search'))),
    };
  });
}

test('the root carries the shared search in its head and filters its list: sections without hits step aside', async () => {
  await phone.draw('/settings', { waitFor: '.settings-overview' });
  const before = await rootState(phone);
  assert.ok(before.headField, 'the search field stands in the shared head');
  assert.ok(before.rows.length > 5 && before.sectionsVisible > 1, 'the whole list shows without a query');

  // One sheet in one area: every other area has nothing to show.
  await searchRoot(phone, 'Backup');
  const state = await rootState(phone);
  assert.ok(state.rows.some((row) => row.href === '/settings/admin/backup'), 'the backup sheet is a hit');
  assert.ok(before.rows.some((row) => row.href === '/settings/admin/family'), 'the family sheet shows without a query');
  assert.ok(!state.rows.some((row) => row.href === '/settings/admin/family'), 'a sheet without a hit steps aside, even in the area that has one');
  assert.ok(state.sectionsVisible < before.sectionsVisible, 'a section without a hit steps aside');
  assert.match(state.status ?? '', /\d/, 'the count line names the hits');

  await searchRoot(phone, '');
  assert.deepEqual((await rootState(phone)).rows, before.rows, 'an empty query brings the whole list back');
});

test('the root lists hits of earlier sheets and options in their own section, the one named like the query first', async () => {
  await phone.draw('/settings', { waitFor: '.settings-overview' });
  await searchRoot(phone, 'passwort');
  const { rows } = await rootState(phone);
  assert.ok(rows[0]?.option, 'the option section stands before the sheets');
  assert.match(rows[0].text, /^Passwort ändern/, 'the option named like the query comes first');
  assert.match(rows[0].href ?? '', /^\/settings\/personal\/account\?(option|section)=/, 'it jumps into its sheet');
  assert.ok(rows.some((row) => !row.option && row.href === '/settings/personal/account'), 'the account sheet stays a hit');
});

test('a root query without hits shows the app empty state with the term, and its reset empties the field', async () => {
  await phone.draw('/settings', { waitFor: '.settings-overview' });
  await searchRoot(phone, 'qqxyzzy');
  const state = await rootState(phone);
  assert.equal(state.status, null, 'the count line stays silent');
  assert.match(state.empty ?? '', /qqxyzzy/);
  assert.equal(state.emptyReset, 1);
  await phone.page.click('.settings-overview > .settings-overview__empty button');
  await phone.page.waitForFunction(() => /** @type {HTMLElement} */ (document.querySelector('.settings-overview > .settings-overview__empty'))?.hidden === true, { polling: 50 });
  assert.equal(await phone.page.$eval(ROOT_FIELD, (el) => /** @type {HTMLInputElement} */ (el).value), '');
  const after = await rootState(phone);
  assert.ok(after.rows.length > 5, 'the list is back');
});

/** What a hit says below its name, by the selector of the hits. @param {Awaited<ReturnType<typeof openSettingsPage>>} frame @param {string} hits @param {string} place */
const placesOf = (frame, hits, place) => frame.page.$$eval(hits, (links, sel) => links.map((a) => ({
  sheet: (a.getAttribute('href') ?? '').split('?')[0], jumps: (a.getAttribute('href') ?? '').includes('?'), place: (a.querySelector(sel)?.textContent ?? '').trim(),
})), place);

test('a hit says where it lies: an option its sheet, a sheet its area', async () => {
  await settings.draw(SHEET, { waitFor: NAV });
  const names = Object.fromEntries(await settings.page.$$eval(`${NAV} .settings-shell__navigation-group a`, (links) =>
    links.map((a) => [a.getAttribute('href'), { sheet: a.textContent?.trim(), area: a.closest('section')?.querySelector('h2')?.textContent?.trim() }])));
  await searchSidebar('passwort');
  const beside = await placesOf(settings, `${NAV} .settings-shell__navigation-results a`, '.settings-shell__navigation-result-domain');
  assert.ok(beside.some((hit) => hit.jumps) && beside.some((hit) => !hit.jumps), 'the case is real: hits of both kinds');
  assert.deepEqual(beside.map((hit) => hit.place), beside.map((hit) => (hit.jumps ? names[hit.sheet].sheet : names[hit.sheet].area)));

  await phone.draw('/settings', { waitFor: '.settings-overview' });
  await searchRoot(phone, 'passwort');
  const inList = await placesOf(phone, '.settings-overview__section--options a', '.settings-overview__row-context');
  assert.ok(inList.length > 0);
  assert.deepEqual(inList.map((hit) => hit.place), inList.map((hit) => names[hit.sheet].sheet));
});

test('the open sheet is marked among the hits too, its options are not, and its area stands out', async () => {
  const ACCOUNT = '/settings/personal/account';
  await settings.draw(ACCOUNT, { waitFor: NAV });
  const areas = await settings.page.$$eval(`${NAV} .settings-shell__navigation-group`, (groups) => groups.map((group) => ({
    open: Boolean(group.querySelector('[aria-current="page"]')), colour: getComputedStyle(/** @type {Element} */ (group.querySelector('h2'))).color,
  })));
  const accent = await tokenValue(settings, 'color', '--color-accent');
  assert.ok(areas.length > 1 && areas.filter((area) => area.open).length === 1, 'the case is real');
  assert.deepEqual(areas.map((area) => area.colour === accent), areas.map((area) => area.open), 'the one area of the open sheet');

  await searchSidebar('passwort');
  const hits = await settings.page.$$eval(`${NAV} .settings-shell__navigation-results a`, (links) => links.map((a) => ({ href: a.getAttribute('href'), current: a.getAttribute('aria-current') })));
  assert.ok(hits.some((hit) => hit.href?.startsWith(`${ACCOUNT}?`)), 'the case is real: an option of the open sheet is a hit');
  assert.deepEqual(hits.filter((hit) => hit.current).map((hit) => [hit.href, hit.current]), [[ACCOUNT, 'page']]);
});

test('a member finds no household sheet in the root search, and it counts none', async () => {
  await phone.draw('/settings', { role: 'member', waitFor: '.settings-overview' });
  await searchRoot(phone, 'Backup');
  const { rows, status, empty } = await rootState(phone);
  assert.deepEqual([rows, status], [[], null]);
  assert.match(empty ?? '', /Backup/);
});

test('a press on a link of the settings stays in the app; with a modifier or the middle button it is left to the browser', async () => {
  await settings.draw(SHEET, { waitFor: NAV });
  await searchSidebar('Zeitzone');
  await phone.draw('/settings', { waitFor: '.settings-overview' });
  await searchRoot(phone, 'passwort');
  for (const [frame, link] of /** @type {Array<[typeof settings, string]>} */ ([
    [settings, `${NAV} .settings-shell__navigation-results a`],
    [phone, '.settings-overview__section:not(.settings-overview__section--options):not([hidden]) .settings-overview__row:not([hidden])'],
    [phone, '.settings-overview__section--options .settings-overview__row'],
  ])) {
    const press = (/** @type {MouseEventInit} */ gesture) => frame.page.$eval(link, (el, init) => {
      let taken = null;
      window.addEventListener('click', (event) => { taken = event.defaultPrevented; event.preventDefault(); }, { once: true });
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
      return taken;
    }, gesture);
    for (const gesture of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      assert.equal(await press(gesture), false, `${link}: ${JSON.stringify(gesture)}`);
    }
    const before = await frame.navigated();
    assert.equal(await press({}), true, link);
    const href = await frame.page.$eval(link, (el) => el.getAttribute('href'));
    assert.deepEqual((await frame.navigated()).slice(before.length).map(([path]) => path), [href], `${link}: one way, to its address`);
  }
});

// ---------------------------------------------------------------------------
// The jump of a search hit into its sheet.
// Replaces: test-settings-navigation.js "die Suche findet einzelne Optionen,
// nicht nur Blaetter" (shell part) and "ein Blatt ohne Suchtreffer ruft t()
// nicht mit einem leeren Schluessel".
// ---------------------------------------------------------------------------

test('a hit with ?option= opens its sheet, marks the option and puts the focus on it', async () => {
  await settings.draw(`${SHEET}?option=settings.timezoneLabel`, { waitFor: '.settings-leaf' });
  await settings.page.waitForSelector('#component-root .settings-search-target', { timeout: 6000 });
  const seen = await settings.page.evaluate(() => {
    const target = /** @type {HTMLElement} */ (document.querySelector('.settings-search-target'));
    return {
      text: target?.textContent ?? '',
      focusInside: Boolean(target && target.contains(document.activeElement)),
      marked: document.querySelectorAll('.settings-search-target').length,
    };
  });
  assert.match(seen.text, /Zeitzone des Haushalts/, 'the carrier of the option is marked');
  assert.equal(seen.marked, 1, 'one carrier, not the whole sheet');
  assert.ok(seen.focusInside, 'the focus moves to the option');
});

// The first draft called t(key) before the check, and the real t() throws on
// null: every sheet opened without ?option= fell into the error state.
test('a sheet opened without ?option= draws its sections and marks nothing', async () => {
  await settings.draw(SHEET, { waitFor: '.settings-leaf' });
  await settings.page.waitForSelector('#component-root .settings-leaf .settings-section', { timeout: 6000 });
  // Long enough for the jump's own wait to have given up.
  await new Promise((resolve) => setTimeout(resolve, 500));
  const seen = await settings.page.evaluate(() => ({
    retry: document.querySelectorAll('.settings-retry-state').length,
    marked: document.querySelectorAll('.settings-search-target').length,
    sections: document.querySelectorAll('.settings-leaf .settings-section').length,
  }));
  assert.equal(seen.retry, 0, 'no section fell into the error state');
  assert.equal(seen.marked, 0);
  assert.ok(seen.sections > 0);
});

// ---------------------------------------------------------------------------
// The sidebar's index row: the way through its groups while it overflows.
// Replaces: test-settings-navigation.js "R22 D13: die Seitenleiste zeigt ihre
// Gruppen als Weg, solange sie ueberlaeuft" (shell part; its CSS asserts stay
// with the stylesheet) and "R23: die Bereichszeile markiert, was man sieht".
// ---------------------------------------------------------------------------


/** The index row and the groups, as the user sees them. */
function indexState() {
  return settings.page.evaluate((nav) => {
    const el = /** @type {HTMLElement} */ (document.querySelector(nav));
    const index = /** @type {HTMLElement} */ (el.querySelector('.settings-shell__navigation-index'));
    return {
      overflowing: el.classList.contains('settings-shell__navigation--overflowing'),
      shown: Boolean(index) && getComputedStyle(index).display !== 'none',
      role: index?.getAttribute('role') ?? null,
      items: [...(index?.querySelectorAll('button') ?? [])].map((b) => ({ id: b.dataset.domainId, type: b.type, current: b.classList.contains('is-current') })),
      groups: [...el.querySelectorAll('.settings-shell__navigation-group')].map((g) => /** @type {HTMLElement} */ (g).dataset.domainId),
      scrollTop: el.scrollTop,
      path: location.pathname + location.search,
    };
  }, NAV);
}

/**
 * Scrolls the sidebar as the user's own gesture does: a wheel event first, then
 * the scroll. `where`: 'top', 'end' or a scrollTop.
 * @param {'top' | 'end' | number} where
 */
function scrollSidebar(where) {
  return settings.page.$eval(NAV, (el, w) => {
    el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 1 }));
    el.scrollTop = w === 'end' ? el.scrollHeight : w === 'top' ? 0 : w;
    el.dispatchEvent(new Event('scroll'));
  }, where);
}

/**
 * Sets the viewport height so that the sidebar overflows by a little (between
 * `min` and `max` px): its first and last group then share the view with
 * others, which is where "first at the top" and "last at the end" decide.
 * Fails rather than measuring something else.
 * @param {number} min @param {number} max
 */
async function overflowBy(min, max) {
  let low = 400;
  let high = 3000;
  for (let step = 0; step < 14; step += 1) {
    const height = Math.round((low + high) / 2);
    await settings.page.setViewport({ ...DESKTOP, height });
    const over = await settings.page.$eval(NAV, async (el) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return el.scrollHeight - el.clientHeight;
    });
    if (over >= min && over <= max) return over;
    if (over > max) low = height; else high = height;
  }
  throw new Error(`no viewport height lets the sidebar overflow by ${min}-${max}px`);
}

/** The id of the marked group, once it is `expected` (or after the wait). */
/** @param {string | undefined} expected */
async function waitForCurrent(expected) {
  await settings.page.waitForFunction((nav, id) => /** @type {HTMLElement} */ (/** @type {HTMLElement} */ (document.querySelector(nav))
    ?.querySelector('.settings-shell__navigation-index-item.is-current'))?.dataset.domainId === id, { polling: 50, timeout: 3000 }, NAV, expected)
    .catch(() => {});
  return (await indexState()).items.find((item) => item.current)?.id ?? null;
}

test('an overflowing sidebar shows one button per group, which scrolls the sidebar and leaves the address alone', async () => {
  await settings.page.setViewport(SHORT);
  try {
    await settings.draw(SHEET, { waitFor: NAV });
    await settings.page.waitForSelector(`${NAV}.settings-shell__navigation--overflowing`, { timeout: 3000 });
    const before = await indexState();
    assert.ok(before.shown, 'the row shows while the sidebar overflows');
    assert.equal(before.role, 'group');
    assert.deepEqual(before.items.map((item) => item.id), before.groups, 'one entry per group, in their order');
    assert.ok(before.items.every((item) => item.type === 'button'), 'buttons, no hash links');

    await searchSidebar('Zeitzone');
    assert.equal((await indexState()).shown, false, 'no row while a query stands');
    await searchSidebar('');

    const last = before.groups.at(-1);
    await settings.page.click(`${NAV} .settings-shell__navigation-index-item[data-domain-id="${last}"]`);
    await settings.page.waitForFunction((nav, top) => /** @type {HTMLElement} */ (document.querySelector(nav)).scrollTop > top, { polling: 50, timeout: 3000 }, NAV, before.scrollTop);
    const after = await indexState();
    assert.equal(after.path, SHEET, 'the address stays with the sheet');
    assert.deepEqual(await settings.navigated(), [], 'no navigation');
  } finally {
    await settings.page.setViewport(DESKTOP);
  }
  // Tall enough for the whole list: no row.
  await settings.page.setViewport({ ...DESKTOP, height: 3000 });
  try {
    await settings.draw(SHEET, { waitFor: NAV });
    await settings.page.waitForFunction((nav) => !/** @type {HTMLElement} */ (document.querySelector(nav)).classList.contains('settings-shell__navigation--overflowing'), { polling: 50, timeout: 3000 }, NAV);
    assert.equal((await indexState()).shown, false, 'without overflow no row');
  } finally {
    await settings.page.setViewport(DESKTOP);
  }
});

test('the index row marks the group of the open sheet, after a gesture what is in view: first at the top, last at the end', async () => {
  await settings.page.setViewport(SHORT);
  try {
    await settings.draw('/settings/modules/calendar-sync', { waitFor: NAV });
    await settings.page.waitForSelector(`${NAV}.settings-shell__navigation--overflowing`, { timeout: 3000 });
    const { groups } = await indexState();
    const own = await settings.page.$eval(`${NAV} .settings-shell__navigation-link--active`, (a) => /** @type {HTMLElement} */ (a.closest('.settings-shell__navigation-group'))?.dataset.domainId);
    assert.equal(await waitForCurrent(own), own, 'before a gesture: the group of the open sheet');

    // A scroll that is no gesture (the frame's own, a resize) keeps the mark.
    await settings.page.$eval(NAV, (el) => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); });
    assert.equal(await waitForCurrent(own), own, 'a scroll without a gesture keeps the group of the open sheet');

    // A gesture of the user's own releases the mark from the open sheet.
    const scrollTo = (/** @type {'top' | 'end' | number} */ where) => scrollSidebar(where);
    await scrollTo('end');
    assert.equal(await waitForCurrent(groups.at(-1)), groups.at(-1), 'at the end: the last group');
    await scrollTo('top');
    assert.equal(await waitForCurrent(groups[0]), groups[0], 'at the very top: the first group');

    // The second group's heading at the search edge: it is the one in view.
    const offset = await settings.page.$eval(NAV, (el, id) => {
      const search = /** @type {HTMLElement} */ (el.querySelector('.settings-shell__navigation-search'));
      const group = /** @type {HTMLElement} */ (/** @type {HTMLElement} */ (el.querySelector(`.settings-shell__navigation-group[data-domain-id="${id}"]`)));
      return group.getBoundingClientRect().top - search.getBoundingClientRect().bottom;
    }, groups[1]);
    await scrollTo(Math.ceil(offset) + 4);
    assert.equal(await waitForCurrent(groups[1]), groups[1], 'the group above the top third');
  } finally {
    await settings.page.setViewport(DESKTOP);
  }
});

test('with a little overflow the index row marks the first group at the very top and the last at the end', async () => {
  try {
    await settings.page.setViewport(SHORT);
    await settings.draw(SHEET, { waitFor: NAV });
    await overflowBy(30, 90);
    const { groups } = await indexState();
    // Many groups are in view at once here; only the rules for the edges name one.
    await scrollSidebar('end');
    assert.equal(await waitForCurrent(groups.at(-1)), groups.at(-1), 'at the end: the last group, though its heading is low');
    await scrollSidebar('top');
    assert.equal(await waitForCurrent(groups[0]), groups[0], 'at the very top: the first group, though others are in view');
    const lineCrossed = await settings.page.$eval(NAV, (el, id) => {
      const search = /** @type {HTMLElement} */ (el.querySelector('.settings-shell__navigation-search'));
      const edge = search.getBoundingClientRect().bottom + 1;
      const line = edge + (el.getBoundingClientRect().bottom - edge) / 3;
      return /** @type {HTMLElement} */ (/** @type {HTMLElement} */ (el.querySelector(`.settings-shell__navigation-group[data-domain-id="${id}"]`))).getBoundingClientRect().top <= line;
    }, groups[1]);
    assert.ok(lineCrossed, 'the case is real: at the top the second group is already above the top third');
  } finally {
    await settings.page.setViewport(DESKTOP);
  }
});

/**
 * Waits until the row is pressed and its transitions are over. If they are not, the case
 * is red here and says what they did: read on, and it would measure a ground in between.
 * @param {Awaited<ReturnType<typeof openSettingsPage>>} frame @param {string} row
 */
async function arrived(frame, row) {
  await frame.page.waitForFunction((sel) => {
    const el = document.querySelector(sel);
    return el?.matches(':active') && el.getAnimations().length === 0;
  }, { polling: 50, timeout: 3000 }, row).catch(async (err) => {
    const seen = await frame.page.$eval(row, (el) => ({
      pressed: el.matches(':active'), visibility: document.visibilityState,
      running: el.getAnimations().map((a) => `${/** @type {CSSTransition} */ (a).transitionProperty}: ${a.playState} at ${a.currentTime} ms${a.pending ? ', pending' : ''}`),
    }));
    throw new Error(`the press did not arrive: ${JSON.stringify(seen)}`, { cause: err });
  });
}

// The feedback of a press comes from the shared rows (list-row.css, `:active`), one layer
// below the frame's own sheet: from there the frame's ground would win and a press would
// show nothing (settings-shell.css, revert-layer).
test('a pressed row answers at once, in the sidebar and in the list', async () => {
  const pressed = async (/** @type {Awaited<ReturnType<typeof openSettingsPage>>} */ frame, /** @type {string} */ row) => {
    const look = () => frame.page.$eval(row, (el) => { const style = getComputedStyle(el); return { ground: style.backgroundColor, pace: style.transitionDuration }; });
    const box = await frame.page.$eval(row, (el) => { el.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    const rest = await look();
    await frame.page.mouse.move(box.x, box.y);
    await frame.page.mouse.down();
    try {
      // The ground moves over the pace of the press: read it where it arrives.
      await arrived(frame, row);
      return { rest, down: await look() };
    } finally {
      // Let go beside the row: a press is no click.
      await frame.page.mouse.move(1, 1);
      await frame.page.mouse.up();
    }
  };
  await settings.draw(SHEET, { waitFor: NAV });
  const answer = await tokenValue(settings, 'backgroundColor', '--color-surface-hover');
  const pace = await tokenValue(settings, 'transitionDuration', '--duration-2xs');
  // The open sheet has a ground of its own, so its answer is not the one of a hover.
  const open = await pressed(settings, `${NAV} .settings-shell__navigation-group a[aria-current="page"]`);
  assert.notEqual(open.rest.ground, answer, 'the case is real: at rest it looks different');
  assert.equal(open.down.ground, answer);
  assert.ok(open.down.pace.split(', ').every((part) => part === pace), `at the pace of a press (${open.down.pace})`);
  assert.ok(!open.rest.pace.split(', ').every((part) => part === pace), 'which is not the one at rest');

  await phone.draw('/settings', { waitFor: '.settings-overview' });
  const row = await pressed(phone, '.settings-overview a[href="/settings/admin/family"]');
  assert.notEqual(row.rest.ground, row.down.ground);
  assert.equal(row.down.ground, await tokenValue(phone, 'backgroundColor', '--color-surface-hover'));
  assert.deepEqual([await settings.navigated(), await phone.navigated()], [[], []], 'nothing was opened');
});

// ---------------------------------------------------------------------------
// The frame draws what the role sees: list, sheet, sidebar and search.
// Replaces: the shell part of test-settings-navigation.js "S1: Admin-Abschnitte
// bleiben fuer Nicht-Admins verborgen - im Blatt, in der Liste und in der Suche"
// (the registry part stays a Node test there).
// ---------------------------------------------------------------------------

const MIXED_SHEET = '/settings/modules/tasks';
/** A sheet of the modules area (which members see) that only an admin may open. */
const ADMIN_ONLY_SHEET = '/settings/modules/active';

/** The section ids a sheet drew, and the sidebar's sheet links. */
/** @param {Awaited<ReturnType<typeof openSettingsPage>>} frame */
function roleView(frame) {
  return frame.page.evaluate(() => ({
    sections: [...document.querySelectorAll('.settings-leaf [id^="settings-section-"]')].map((el) => el.id).sort(),
    sidebar: [...document.querySelectorAll('.settings-shell__navigation-group a')].map((a) => a.getAttribute('href') ?? ''),
  }));
}

test('a sheet with household sections draws them for the admin and leaves them out for a member', async () => {
  await settings.draw(MIXED_SHEET, { waitFor: '.settings-leaf' });
  await settings.page.waitForSelector('#settings-section-options-tasks', { timeout: 6000 });
  const admin = await roleView(settings);
  assert.ok(admin.sections.includes('settings-section-options-tasks'), 'the admin sees the household section');
  assert.ok(admin.sidebar.some((href) => href.startsWith('/settings/admin/')), 'and the household sheets in the sidebar');
  // An area both roles see still holds sheets only the admin may open.
  assert.ok(admin.sidebar.includes(ADMIN_ONLY_SHEET), 'and the household sheets of the modules area');
  const household = async () => (await sidebarState()).results.filter((hit) => /^\/settings\/admin\//.test(hit.href ?? ''));
  await searchSidebar('Einladung');
  assert.ok((await household()).length > 0, 'the search finds a household option by this word');
  await settings.clear();

  await settings.draw(MIXED_SHEET, { role: 'member', waitFor: '.settings-leaf' });
  await settings.page.waitForSelector('#settings-section-personal-tasks', { timeout: 6000 });
  const member = await roleView(settings);
  assert.deepEqual(member.sections, ['settings-section-personal-tasks'], 'a member sees only the own section');
  assert.deepEqual(member.sidebar.filter((href) => href.startsWith('/settings/admin/')), [], 'no household sheet in the sidebar');
  assert.ok(!member.sidebar.includes(ADMIN_ONLY_SHEET), 'not even in an area the member sees');
  assert.ok(member.sidebar.some((href) => href.startsWith('/settings/modules/')), 'the modules area itself stays');

  await searchSidebar('Einladung');
  assert.deepEqual(await household(), [], 'which the same search does not find for a member');
});

test('the root list of a member holds no household sheet', async () => {
  await phone.draw('/settings', { role: 'member', waitFor: '.settings-overview' });
  const { rows } = await rootState(phone);
  assert.ok(rows.length > 3, 'the member has a list');
  assert.deepEqual(rows.filter((row) => row.href?.startsWith('/settings/admin/') || row.href === ADMIN_ONLY_SHEET).map((row) => row.href), []);
  await phone.clear();
  await phone.draw('/settings', { waitFor: '.settings-overview' });
  const adminRows = (await rootState(phone)).rows;
  assert.ok(adminRows.some((row) => row.href?.startsWith('/settings/admin/')), 'the admin list has them');
  assert.ok(adminRows.some((row) => row.href === ADMIN_ONLY_SHEET), 'also those of the modules area');
});

// ---------------------------------------------------------------------------
// 3a-2: the head of a sheet, its way back and its jump marks
// Replaces, in test-settings-navigation.js: "der Rueckweg im Blatt steht im
// klebenden Kopf, nicht im Inhalt", "R16: die Sprungmarken sind Links im Blatt,
// eine scrollende Zeile, und springen ohne Neuaufbau", "R16: im Blatt mit
// Sprungmarken steht die Beschreibung mobil nur im Baum", "R17: die Sprungmarken
// heissen wie die Ueberschriften der Abschnitte, nicht wie die Registry", "R21:
// die Sprungmarken sind Textlinks, nicht in der Optik der Auswahl-Chips", "R22
// D13: das Siegel steht am Blatt-Titel, nicht neben "< Einstellungen"", "R22 D13:
// die Sprungmarken zeigen den Ueberlauf mit dem geteilten Anriss" and "R24 E4:
// das Blatt nennt sich mobil in der Leiste, mit seinem Zeichen, ohne
// Beschreibung"; in test-typography.js "Settings zeigen auf Leaf-Seiten nur den
// Leaf-Titel als sichtbare Hauptueberschrift"; the settings part of
// test-mobile-chrome.js "D8"; in test-account-password-card.js "Kopf und
// Uebersichtszeile der Einstellungen reichen das Konto an die Unterzeile weiter";
// in test-frontend-audit.js "R20: die Einstellungsleiste beginnt mit einer
// Sprungmarke ins Blatt".
// ---------------------------------------------------------------------------

/** Five sections: long enough for jump marks, and a module with its own mark. */
const LONG_SHEET = '/settings/modules/calendar';
const OVERVIEW_OF_MODULES = '/settings?view=domain&domain=modules';

/**
 * What of the sheet's head a person SEES: an element counts only with the part
 * no ancestor clips away, so a heading kept for the screen reader (clipped to a
 * pixel) is in the tree and not seen.
 * @param {Awaited<ReturnType<typeof openSettingsPage>>} frame
 */
function headState(frame) {
  return frame.page.evaluate(() => {
    const seen = (/** @type {Element | null | undefined} */ el) => {
      if (!el || !el.getClientRects().length || getComputedStyle(el).visibility !== 'visible') return false;
      let { left, top, right, bottom } = el.getBoundingClientRect();
      for (let up = /** @type {Element | null} */ (el); up && up !== document.body; up = up.parentElement) {
        if (up !== el && getComputedStyle(up).overflow === 'visible') continue;
        const box = up.getBoundingClientRect();
        left = Math.max(left, box.left); right = Math.min(right, box.right);
        top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom);
      }
      return right - left > 1 && bottom - top > 1;
    };
    const inTree = (/** @type {Element | null | undefined} */ el) => Boolean(el) && Boolean(el?.getClientRects().length)
      && getComputedStyle(/** @type {Element} */ (el)).visibility === 'visible' && !el?.closest('[aria-hidden="true"]');
    const text = (/** @type {Element | null | undefined} */ el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const root = /** @type {HTMLElement} */ (document.getElementById('component-root'));
    const bar = /** @type {HTMLElement | null} */ (root.querySelector('.page-toolbar'));
    const back = bar?.querySelector('.settings-toolbar__back');
    const name = bar?.querySelector('.settings-toolbar__leaf-name');
    const middle = (/** @type {Element | null | undefined} */ el) => {
      const box = el?.getBoundingClientRect();
      return box ? (box.top + box.bottom) / 2 : NaN;
    };
    const description = root.querySelector('.settings-leaf-header__description');
    const headingSeal = root.querySelector('h1 .module-seal');
    return {
      bar: { seen: seen(bar), height: bar?.getBoundingClientRect().height ?? 0, sealSeen: seen(bar?.querySelector(':scope > .module-seal')) },
      back: {
        seen: seen(back), label: back?.getAttribute('aria-label') ?? null, href: back?.getAttribute('href') ?? null,
        word: text(back?.querySelector('.settings-toolbar__back-label')), wordSeen: seen(back?.querySelector('.settings-toolbar__back-label')), signSeen: seen(back?.querySelector('.settings-toolbar__back-icon')),
        top: back?.getBoundingClientRect().top ?? NaN, inSheet: Boolean(root.querySelector('#settings-sheet .settings-toolbar__back')),
      },
      name: {
        seen: seen(name), text: text(name), inTree: inTree(name), offset: Math.abs(middle(name) - middle(back)),
        icon: /** @type {HTMLElement | null} */ (name?.querySelector('[data-lucide]'))?.dataset.lucide ?? null,
      },
      module: { seen: seen(bar?.querySelector('.settings-toolbar__module-name')), text: text(bar?.querySelector('.settings-toolbar__module-name')) },
      breadcrumb: { seen: seen(root.querySelector('.settings-breadcrumb')), hrefs: [...root.querySelectorAll('.settings-breadcrumb a')].map((a) => a.getAttribute('href')) },
      sidebarSeen: seen(root.querySelector('.settings-shell__navigation')),
      headings: [...root.querySelectorAll('h1')].map((h) => ({ text: text(h), seen: seen(h), inTree: inTree(h) })),
      description: { text: text(description), seen: seen(description), inTree: inTree(description) },
      headingSeal: { seen: seen(headingSeal), inTree: inTree(headingSeal), width: headingSeal?.getBoundingClientRect().width ?? 0, drawn: Boolean(headingSeal?.querySelector('svg, i')) },
    };
  });
}

test('on a phone the head of a sheet is one row: the way back as a sign, the mark of the sheet and its name', async () => {
  await phone.draw(LONG_SHEET, { waitFor: '.settings-leaf' });
  const head = await headState(phone);
  assert.ok(head.back.seen && head.back.signSeen, 'the way back stands in the head');
  assert.deepEqual([head.back.word, head.back.wordSeen], ['Einstellungen', false], 'beside the name it is a sign, its word is there and not seen');
  assert.equal(head.back.label, 'Zurück zu Einstellungen', 'which says its word to a screen reader');
  assert.equal(head.breadcrumb.seen, false, 'one way back, not two');
  assert.equal(head.module.seen, false, 'the name of the module steps aside');

  assert.ok(head.name.seen, 'the sheet names itself in the head');
  assert.equal(head.name.text, 'Kalender');
  assert.equal(head.name.icon, 'calendar', 'with the mark of the sheet, not the gear of the settings');
  assert.ok(head.name.offset <= 2, 'in one row with the way back');

  // The name in the head is a picture; the outline keeps the sheet's own heading.
  assert.equal(head.name.inTree, false, 'the name in the head is not read twice');
  assert.deepEqual(head.headings, [{ text: 'Kalender', seen: false, inTree: true }], 'the one heading stays in the tree');
  assert.ok(head.description.text.length > 10 && head.description.inTree, 'the description stays for the screen reader');
  assert.equal(head.description.seen, false, 'and takes no room above the first control');
});

test('a long sheet name does not make the head on a phone taller than the head of the root', async () => {
  const small = { width: 320, height: 640, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
  const usual = phone.page.viewport();
  await phone.page.setViewport(small);
  try {
    await phone.draw('/settings', { waitFor: '.settings-overview' });
    const root = await headState(phone);
    await phone.clear();
    await phone.draw('/settings/modules/calendar-sync', { waitFor: '.settings-leaf' });
    const sheet = await headState(phone);
    assert.equal(sheet.name.text, 'Kalender-Synchronisation', 'a name longer than the row');
    assert.ok(root.bar.height > 0);
    assert.equal(sheet.bar.height, root.bar.height, 'the name is cut, the row stays one row');
  } finally {
    await phone.page.setViewport(usual);
  }
});

test('the way back stays in view while a long sheet scrolls, and leads to the overview', async () => {
  await phone.draw(LONG_SHEET, { waitFor: '.settings-leaf' });
  const before = await headState(phone);
  await phone.page.evaluate(() => window.scrollTo(0, 700));
  await phone.page.waitForFunction(() => window.scrollY > 600, { polling: 50, timeout: 3000 });
  const after = await headState(phone);
  assert.ok(after.back.seen, 'the head sticks');
  assert.equal(after.back.top, before.back.top, 'and does not scroll away with the sheet');

  await phone.page.click('.settings-toolbar__back');
  assert.deepEqual((await phone.navigated()).map(([path]) => path), [OVERVIEW_OF_MODULES], 'in the app, to the area the sheet belongs to');
  await phone.page.evaluate(() => window.scrollTo(0, 0));
});

test('the way back stands before the sheet has loaded', async () => {
  await phone.hold('/preferences');
  const drawn = phone.draw(LONG_SHEET, { waitFor: '.settings-leaf' });
  try {
    await phone.page.waitForSelector('.settings-leaf[aria-busy="true"]', { timeout: 3000 });
    const loading = await phone.page.$('.settings-leaf[aria-busy="true"]');
    const head = await headState(phone);
    assert.ok(loading && await phone.heldCount() > 0, 'the case is real: the sheet waits for an answer');
    assert.ok(head.back.seen, 'a sheet that hangs still has a way out');
    assert.equal(head.name.text, 'Kalender', 'and its name');
  } finally {
    // Also after a failed assertion: the draw must not outlive its case.
    await phone.release();
    await drawn;
  }
});

test('every width shows one main heading and one way back: head, breadcrumb or sidebar', async () => {
  try {
    await settings.page.setViewport(NARROW);
    await settings.draw(LONG_SHEET, { waitFor: '.settings-leaf' });
    // The router puts the module's seal into the head (public/router.ts wireToolbar).
    await settings.page.evaluate(`(async () => {
      const { wireCollapsingHeader } = await import('/utils/collapsing-header.js');
      wireCollapsingHeader(document.querySelector('.page-toolbar'), {
        sealIcon: () => document.createElementNS('http://www.w3.org/2000/svg', 'svg'),
      });
    })()`);
    const narrow = await headState(settings);
    assert.equal(narrow.bar.seen, false, 'between phone and sidebar the head is off');
    assert.ok(narrow.breadcrumb.seen, 'the breadcrumb leads back');
    assert.deepEqual(narrow.breadcrumb.hrefs, ['/settings?view=domains', OVERVIEW_OF_MODULES], 'to the overview and to the area');
    assert.equal(narrow.sidebarSeen, false);
    assert.deepEqual(narrow.headings, [{ text: 'Kalender', seen: true, inTree: true }]);
    assert.ok(narrow.description.seen, 'here the description shows');
    assert.ok(narrow.headingSeal.seen && narrow.headingSeal.drawn, 'no head, so the seal stands at the title');
    assert.equal(`${narrow.headingSeal.width}px`, await tokenValue(settings, 'width', '--target-sm'), 'in the rank of a large title');
    assert.equal(narrow.headingSeal.inTree, false, 'as decoration');
    const tone = await settings.page.$eval('h1 .module-seal', (el) => getComputedStyle(el).getPropertyValue('--seal-accent').trim());
    const own = await settings.page.$eval('.settings-page', (el) => getComputedStyle(el).getPropertyValue('--module-settings').trim());
    assert.ok(own.length > 0);
    assert.equal(tone, own, 'in the tone of the settings, where the shell gives none');

    await settings.page.setViewport(DESKTOP);
    await settings.page.waitForFunction(() => getComputedStyle(/** @type {Element} */ (document.querySelector('.settings-breadcrumb'))).display === 'none', { polling: 50, timeout: 3000 });
    const wide = await headState(settings);
    assert.ok(wide.bar.seen && wide.module.seen, 'beside the sidebar the head names the module, as in every module');
    assert.equal(wide.module.text, 'Einstellungen');
    assert.ok(wide.bar.sealSeen, 'with the seal the shell gives it');
    assert.equal(wide.headingSeal.seen, false, 'so the title carries none');
    assert.equal(wide.name.seen, false, 'and the sheet is named once, by its heading');
    assert.equal(wide.back.seen, false);
    assert.ok(wide.sidebarSeen, 'the sidebar is the way back');
    assert.deepEqual(wide.headings, [{ text: 'Kalender', seen: true, inTree: true }], 'the module name is no second main heading');

    await settings.page.setViewport({ ...NARROW, width: 700 });
    await settings.page.waitForFunction(() => getComputedStyle(/** @type {Element} */ (document.querySelector('.page-toolbar'))).display !== 'none'
      && getComputedStyle(/** @type {Element} */ (document.querySelector('.settings-toolbar__back'))).display !== 'none', { polling: 50, timeout: 3000 });
    const small = await headState(settings);
    assert.ok(small.bar.seen && small.back.seen);
    assert.equal(small.bar.sealSeen, false, 'beside the way back no gear: the sheet carries its own mark');
  } finally {
    await settings.page.setViewport(DESKTOP);
  }
});

test('the root shows its title once', async () => {
  await phone.draw('/settings', { waitFor: '.settings-overview' });
  const head = await headState(phone);
  assert.deepEqual(head.headings, [{ text: 'Einstellungen', seen: true, inTree: true }]);
  const below = await phone.page.$$eval('#settings-sheet h1, #settings-sheet h2, #settings-sheet p', (els) => els.map((el) => el.textContent.trim()));
  assert.ok(below.includes('Module'), 'the list below has headings of its own');
  assert.ok(!below.includes('Einstellungen'), 'and does not repeat the title');
  assert.equal(head.back.href, null, 'and the root has no way back');
});

test('an account without a password reads no "Passwort" in its line, on the sheet and in the list', async () => {
  const ROW = 'a[href="/settings/personal/account"]';
  const lines = async (/** @type {Record<string, unknown>} */ user) => {
    await settings.draw('/settings/personal/account', { user, waitFor: '.settings-leaf' });
    const sheet = (await headState(settings)).description.text;
    await settings.clear();
    await phone.draw('/settings', { user, waitFor: '.settings-overview' });
    const row = await phone.page.$eval(`.settings-overview ${ROW}`, (el) => el.textContent.replace(/\s+/g, ' ').trim());
    await phone.clear();
    return { sheet, row };
  };
  const usual = await lines({ sso_only: false });
  assert.match(usual.sheet, /Passwort/);
  assert.match(usual.row, /Passwort/);
  const single = await lines({ sso_only: true });
  assert.match(single.sheet, /^Profil und Kontaktdaten/);
  assert.match(single.row, /Profil und Kontaktdaten/);
  assert.doesNotMatch(single.sheet + single.row, /Passwort/);
});

test('the account sheet keeps "Mein Konto" in its outline and out of the picture', async () => {
  await settings.draw('/settings/personal/account', { waitFor: '.settings-leaf' });
  const heading = await settings.page.$$eval('.settings-leaf h2', (els) => els.filter((el) => el.textContent.trim() === 'Mein Konto')
    .map((el) => ({ rendered: el.getClientRects().length > 0, width: el.getBoundingClientRect().width })));
  assert.equal(heading.length, 1);
  assert.ok(heading[0].rendered && heading[0].width <= 1);
});

// The jump marks ---------------------------------------------------------------

const MARKS = '.settings-leaf nav ul a[href*="section="]';

/** The marks and what the sections they lead to are called. */
/** @param {Awaited<ReturnType<typeof openSettingsPage>>} frame */
function markState(frame) {
  return frame.page.evaluate((sel) => {
    const text = (/** @type {Element | null | undefined} */ el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const links = /** @type {HTMLAnchorElement[]} */ ([...document.querySelectorAll(sel)]);
    const nav = links[0]?.closest('nav');
    const list = links[0]?.closest('ul');
    return {
      name: text(document.getElementById(nav?.getAttribute('aria-labelledby') ?? '')),
      shown: Boolean(nav) && getComputedStyle(/** @type {Element} */ (nav)).visibility === 'visible',
      height: nav?.getBoundingClientRect().height ?? 0,
      rows: new Set(links.map((a) => Math.round(a.getBoundingClientRect().top))).size,
      overflow: (list?.scrollWidth ?? 0) - (list?.clientWidth ?? 0),
      fade: list ? getComputedStyle(list).maskImage : '',
      scrolls: list ? ['auto', 'scroll'].includes(getComputedStyle(list).overflowX) : false,
      first: nav ? Boolean(nav.compareDocumentPosition(/** @type {Node} */ (document.querySelector('[id^="settings-section-"]'))) & Node.DOCUMENT_POSITION_FOLLOWING) : false,
      marks: links.map((a) => {
        const section = new URL(a.href).searchParams.get('section') ?? '';
        const host = document.getElementById(`settings-section-${section}`);
        // What the eye finds there: the first heading, else the name of the first row.
        const heading = [...(host?.querySelectorAll('h2, h3, h4, legend') ?? [])].find((el) => el.getClientRects().length > 0)
          ?? host?.querySelector('.toggle-row__label');
        return { text: text(a), path: new URL(a.href).pathname, section, target: text(heading) };
      }),
    };
  }, MARKS);
}

test('a sheet with many sections starts with one link per section, called like the heading it leads to', async () => {
  await settings.draw(LONG_SHEET, { waitFor: '.settings-leaf' });
  const calendar = await markState(settings);
  assert.equal(calendar.name, 'Kalender', 'the navigation is called like the sheet');
  assert.ok(calendar.shown && calendar.first, 'before the first section');
  assert.deepEqual(calendar.marks.map((mark) => mark.section),
    ['personal-calendar', 'personal-calendar-subscriptions', 'personal-feeds', 'feed-birthdays', 'modules-calendar']);
  assert.ok(calendar.marks.every((mark) => mark.path === LONG_SHEET), 'real links into this sheet');
  assert.deepEqual(calendar.marks.map((mark) => mark.text), calendar.marks.map((mark) => mark.target));
  // Not the names of the sheets the sections were before.
  assert.equal(calendar.marks[1].text, 'ICS-Abonnements', 'not "Kalender-Abos"');
  await settings.clear();

  await settings.draw('/settings/modules/health', { waitFor: '.settings-leaf' });
  const health = await markState(settings);
  assert.deepEqual(health.marks.map((mark) => mark.text), health.marks.map((mark) => mark.target));
  assert.equal(health.marks.at(-1)?.text, 'Vorsorge-Arten', 'the title of a card is a heading too');
  await settings.clear();

  await settings.draw('/settings/modules/tasks', { waitFor: '.settings-leaf' });
  assert.equal((await settings.query('.settings-sheet-section')).length, 3, 'a short sheet');
  assert.equal((await settings.query('.settings-leaf nav')).length, 0, 'gets no marks');
});

test('a mark jumps inside the standing sheet: focus on the heading, the address and the history entry come along', async () => {
  await settings.draw(LONG_SHEET, { waitFor: '.settings-leaf' });
  const { marks } = await markState(settings);
  // The last section: a jump to the first would end where the sheet starts.
  const last = /** @type {{ section: string, target: string }} */ (marks.at(-1));
  const before = await settings.page.evaluate((id, path) => {
    history.replaceState({ path, kept: 'yes' }, '', location.href);
    /** @type {any} */ (window).__standing = document.querySelector('.settings-leaf');
    return /** @type {HTMLElement} */ (document.getElementById(`settings-section-${id}`)).getBoundingClientRect().top;
  }, last.section, LONG_SHEET);
  assert.ok(before > DESKTOP.height, 'the case is real: the section is out of view');

  await settings.page.$eval(`${MARKS}[href$="section=${last.section}"]`, (el) => { el.scrollIntoView({ inline: 'center', block: 'nearest' }); });
  await settings.page.click(`${MARKS}[href$="section=${last.section}"]`);
  await settings.page.waitForFunction((id) => document.getElementById(`settings-section-${id}`)?.contains(document.activeElement), { polling: 50, timeout: 3000 }, last.section)
    .catch(() => {});
  const rest = await restBelowHead(settings, `#settings-section-${last.section}`);
  const after = await settings.page.evaluate(() => ({
    focus: document.activeElement?.textContent?.trim() ?? '',
    standing: /** @type {any} */ (window).__standing === document.querySelector('.settings-leaf'),
    address: location.pathname + location.search,
    state: history.state,
  }));
  const address = `${LONG_SHEET}?section=${last.section}`;
  assert.equal(after.focus, last.target, 'the focus stands on the heading of the section');
  assert.ok(rest.top >= rest.head && rest.top < rest.head + 60, `the section starts right below the head (top ${rest.top}, head ${rest.head})`);
  assert.ok(after.standing, 'the sheet was not built anew');
  assert.deepEqual(await settings.navigated(), [], 'nor asked for from the router');
  assert.equal(after.address, address, 'a reload lands here');
  // Back reads the entry before the address (shell/router/global-events.ts, popstate).
  assert.deepEqual(after.state, { path: address, kept: 'yes' });
});

test('a mark opened with a modifier or the middle button stays with the browser', async () => {
  await settings.draw(LONG_SHEET, { waitFor: '.settings-leaf' });
  const taken = (/** @type {MouseEventInit} */ gesture) => settings.page.evaluate((sel, init) => {
    const link = /** @type {HTMLElement} */ (document.querySelector(sel));
    let prevented = null;
    window.addEventListener('click', (event) => { prevented = event.defaultPrevented; event.preventDefault(); }, { once: true });
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
    return prevented;
  }, MARKS, gesture);
  for (const gesture of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
    assert.equal(await taken(gesture), false, `the frame leaves ${JSON.stringify(gesture)} alone`);
  }
  assert.equal(await settings.page.evaluate(() => location.search), '', 'and the address too');
  assert.equal(await taken({}), true, 'a plain click it takes');
  assert.match(await settings.page.evaluate(() => location.search), /^\?section=/);
});

test('the marks are one row of text links in every width, which fades where it goes on', async () => {
  try {
    await phone.draw(LONG_SHEET, { waitFor: '.settings-leaf' });
    const start = await markState(phone);
    assert.equal(start.rows, 1, 'one row on the phone');
    assert.ok(start.overflow > 50, 'the case is real: the row is longer than the screen');
    assert.match(start.fade, /gradient/, 'the edge says that it goes on');
    assert.ok(start.scrolls, 'and a finger can move it');
    await phone.page.$eval(MARKS, (el) => { const list = /** @type {HTMLElement} */ (el.closest('ul')); list.scrollLeft = list.scrollWidth; });
    await phone.page.waitForFunction((sel, was) => getComputedStyle(/** @type {Element} */ (document.querySelector(sel)?.closest('ul'))).maskImage !== was, { polling: 50, timeout: 3000 }, MARKS, start.fade);
    assert.match((await markState(phone)).fade, /gradient/, 'at the end the fade stands at the start');

    for (const viewport of [NARROW, DESKTOP]) {
      await settings.page.setViewport(viewport);
      await settings.draw(LONG_SHEET, { waitFor: '.settings-leaf' });
      const state = await markState(settings);
      assert.ok(state.overflow > 0, `the case is real at ${viewport.width}: the row runs over`);
      assert.equal(state.rows, 1, `one row at ${viewport.width}`);
      assert.match(state.fade, /gradient/);
      await settings.clear();
    }
    await settings.draw('/settings/modules/health', { waitFor: '.settings-leaf' });
    const fits = await markState(settings);
    assert.equal(fits.overflow, 0);
    assert.equal(fits.fade, 'none', 'a row that fits does not fade');

    // The colour of an action, the size of secondary text, no capsule.
    const look = await settings.page.$eval(MARKS, (el) => {
      const style = getComputedStyle(el);
      return { color: style.color, size: style.fontSize, border: style.borderTopWidth, ground: style.backgroundColor, image: style.backgroundImage };
    });
    assert.equal(look.color, await tokenValue(settings, 'color', '--color-accent'));
    assert.notEqual(look.color, await tokenValue(settings, 'color', '--color-text-primary'));
    assert.equal(look.size, await tokenValue(settings, 'fontSize', '--type-secondary'));
    assert.deepEqual([look.border, look.ground, look.image], ['0px', 'rgba(0, 0, 0, 0)', 'none']);
  } finally {
    await settings.page.setViewport(DESKTOP);
  }
});

test('the marks wait for the names of the sections, but not for a section that hangs', async () => {
  // This section draws nothing before its answer: until then its mark can only say
  // the registry's name, "Feed-Abos".
  await settings.hold('/calendar/feed');
  const markOf = (/** @type {Awaited<ReturnType<typeof markState>>} */ state, /** @type {string} */ section) => state.marks.find((mark) => mark.section === section)?.text;
  const drawn = settings.draw(LONG_SHEET, { waitFor: '.settings-leaf' });
  try {
    await settings.page.waitForSelector('.settings-leaf[aria-busy="true"] .settings-sheet-jump', { timeout: 3000 });
    const waiting = await markState(settings);
    assert.equal(waiting.shown, false, 'no mark shows a name that will change');
    assert.ok(waiting.height > 20, 'the row keeps its place');

    await drawn;
    assert.ok(await settings.heldCount() > 0, 'the case is real: one section still waits');
    const late = await markState(settings);
    assert.ok(late.shown, 'after the wait the marks stand');
    // The registry calls this one "Kalender": only the finished section can say "Termine".
    assert.equal(markOf(late, 'modules-calendar'), 'Termine', 'a finished section has its name, though another still loads');
    assert.equal(markOf(late, 'personal-feeds'), 'Feed-Abos', 'the one that hangs has the name to fall back on');

    await settings.release();
    await settings.page.waitForFunction((sel) => document.querySelector(sel)?.textContent !== 'Feed-Abos', { polling: 50, timeout: 3000 }, `${MARKS}[href$="section=personal-feeds"]`)
      .catch(() => {});
    assert.equal(markOf(await markState(settings), 'personal-feeds'), 'Kalender-Feed exportieren', 'and takes its own when it arrives');
  } finally {
    // Also after a failed assertion: the draw must not outlive its case.
    await settings.release();
    await drawn;
  }
});

test('the first stop of the sidebar skips it: into the sheet, without a trace in the address', async () => {
  await settings.draw(LONG_SHEET, { waitFor: '.settings-leaf' });
  await settings.page.evaluate(() => {
    /** @type {HTMLElement} */ (document.activeElement)?.blur();
    // The next Tab starts at the top of the document.
    const top = document.createElement('button');
    top.id = 'before-the-frame';
    document.getElementById('component-root')?.before(top);
    top.focus();
  });
  try {
    assert.ok(await settings.page.$eval(`${NAV} a[href="#settings-sheet"]`, (el) => el.getBoundingClientRect().width) <= 1, 'out of the picture until the focus reaches it');
    await settings.page.keyboard.press('Tab');
    const stop = await settings.page.evaluate((nav) => {
      const el = /** @type {HTMLElement} */ (document.activeElement);
      return { text: el.textContent.trim(), inSidebar: Boolean(el.closest(nav)), width: el.getBoundingClientRect().width };
    }, NAV);
    assert.ok(stop.inSidebar);
    assert.equal(stop.text, 'Zur Einstellung springen', 'before the search and all the entries');
    assert.ok(stop.width > 20, 'the focus makes it visible');

    await settings.page.keyboard.press('Enter');
    const landed = await settings.page.evaluate(() => {
      const el = /** @type {HTMLElement} */ (document.activeElement);
      const sheet = /** @type {HTMLElement} */ (document.getElementById('settings-sheet'));
      const stops = [...sheet.querySelectorAll('a[href], button, input, select, textarea')].filter((e) => e.getClientRects().length > 0);
      return { first: stops[0] === el, address: location.pathname + location.search + location.hash };
    });
    assert.ok(landed.first, 'the first control of the sheet that shows');
    assert.equal(landed.address, LONG_SHEET);
  } finally {
    await settings.page.evaluate(() => document.getElementById('before-the-frame')?.remove());
  }
});

// Beside the sidebar there is always a sheet (the root preselects one, S3), so the
// skip has a target there. Where the list IS the page there is none.
test('the skip shows only where a sheet stands beside the sidebar', async () => {
  const stops = (/** @type {Awaited<ReturnType<typeof openSettingsPage>>} */ frame) => frame.page.evaluate(() => ({
    skips: [...document.querySelectorAll('a[href="#settings-sheet"]')].filter((el) => el.getClientRects().length > 0).length,
    sheet: Boolean(document.querySelector('.settings-leaf')),
  }));
  await settings.draw('/settings', { waitFor: '.settings-leaf' });
  assert.deepEqual(await stops(settings), { skips: 1, sheet: true }, 'the root at desktop width: a sheet, and the way into it');
  await settings.clear();

  await phone.draw('/settings', { waitFor: '.settings-overview' });
  assert.deepEqual(await stops(phone), { skips: 0, sheet: false }, 'on the root list no stop that leads nowhere');
  await phone.clear();
  await settings.page.setViewport(NARROW);
  try {
    await settings.draw('/settings', { waitFor: '.settings-overview' });
    assert.deepEqual(await stops(settings), { skips: 0, sheet: false }, 'nor below the split');
  } finally {
    await settings.page.setViewport(DESKTOP);
  }
});
