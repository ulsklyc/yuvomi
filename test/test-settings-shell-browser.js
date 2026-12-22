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
import { openSettingsPage } from './settings-harness.js';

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

before(async () => {
  harness = await startHarness();
  settings = await openSettingsPage(harness, { device: 'desktop' });
  phone = await openSettingsPage(harness, { device: 'mobile' });
});

afterEach(async () => {
  for (const frame of [settings, phone]) {
    await frame.clear();
    assert.deepEqual(frame.takeErrors(), [], 'the page reported errors');
  }
});

after(async () => {
  await settings?.close();
  await phone?.close();
  await harness?.close();
});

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

test('the sidebar has the one shared search field and lists every sheet while it is empty', async () => {
  await settings.draw(SHEET, { waitFor: NAV });
  const state = await sidebarState();
  assert.equal(state.fields, 1, 'one search field, no second one next to the capsule');
  assert.ok(state.groups > 0 && state.groupsVisible === state.groups, 'every group shows while nothing is searched');
  assert.equal(state.status, null, 'no count line without a query');
  assert.equal(state.statusRole, 'status', 'the count line is a live region');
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

const SHORT = { width: 1280, height: 560, deviceScaleFactor: 1, isMobile: false, hasTouch: false };
const DESKTOP = { width: 1280, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false };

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
  await settings.clear();

  await settings.draw(MIXED_SHEET, { role: 'member', waitFor: '.settings-leaf' });
  await settings.page.waitForSelector('#settings-section-personal-tasks', { timeout: 6000 });
  const member = await roleView(settings);
  assert.deepEqual(member.sections, ['settings-section-personal-tasks'], 'a member sees only the own section');
  assert.deepEqual(member.sidebar.filter((href) => href.startsWith('/settings/admin/')), [], 'no household sheet in the sidebar');
  assert.ok(!member.sidebar.includes(ADMIN_ONLY_SHEET), 'not even in an area the member sees');
  assert.ok(member.sidebar.some((href) => href.startsWith('/settings/modules/')), 'the modules area itself stays');

  await searchSidebar('Einladung');
  const { results } = await sidebarState();
  assert.deepEqual(results.filter((hit) => /^\/settings\/admin\//.test(hit.href ?? '')), [], 'the search finds no household option for a member');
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
