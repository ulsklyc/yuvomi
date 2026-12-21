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

before(async () => {
  harness = await startHarness();
  settings = await openSettingsPage(harness, { device: 'desktop' });
});

afterEach(async () => {
  await settings.clear();
  assert.deepEqual(settings.takeErrors(), [], 'the page reported errors');
});

after(async () => {
  await settings?.close();
  await harness?.close();
});

const SHEET = '/settings/personal/appearance';
const NAV = '.settings-shell__navigation';
const FIELD = '#settings-navigation-search';

/**
 * Types `text` into the sidebar's search field (cleared first) and waits until
 * the frame answered: a status line, or the empty state.
 * @param {string} text
 */
async function searchSidebar(text) {
  const { page } = settings;
  await page.click(FIELD, { clickCount: 3 });
  await page.keyboard.press('Backspace');
  if (text) await page.type(FIELD, text);
  await page.waitForFunction((nav, searching) => {
    const el = document.querySelector(nav);
    if (!el) return false;
    const results = el.querySelector('.settings-shell__navigation-results');
    return searching ? results && !results.hidden : results?.hidden !== false;
  }, {}, NAV, Boolean(text.trim()));
}

/** What the sidebar shows right now, as plain data. */
function sidebarState() {
  return settings.page.evaluate((nav) => {
    const el = document.querySelector(nav);
    const visible = (node) => Boolean(node) && !node.closest('[hidden]');
    const status = el.querySelector('[role="status"]');
    return {
      groupsVisible: [...el.querySelectorAll('.settings-shell__navigation-group')].filter(visible).length,
      groups: el.querySelectorAll('.settings-shell__navigation-group').length,
      results: [...el.querySelectorAll('.settings-shell__navigation-results a')].filter(visible)
        .map((a) => ({ text: a.textContent.replace(/\s+/g, ' ').trim(), href: a.getAttribute('href') })),
      status: visible(status) ? status.textContent.trim() : null,
      statusRole: status?.getAttribute('role') ?? null,
      empty: visible(el.querySelector('.settings-shell__navigation-empty'))
        ? el.querySelector('.settings-shell__navigation-empty').textContent.replace(/\s+/g, ' ').trim() : null,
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
  await settings.page.waitForFunction((nav) => document.querySelector(nav)?.querySelector('.settings-shell__navigation-results')?.hidden === true, {}, NAV);
  state = await sidebarState();
  assert.equal(await settings.page.$eval(FIELD, (el) => /** @type {HTMLInputElement} */ (el).value), '', 'the reset empties the field');
  assert.equal(state.groupsVisible, state.groups, 'the groups are back');
  assert.equal(state.empty, null);
});
