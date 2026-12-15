/**
 * Test: the page files of the page golden master (test/page-golden/<page>.js)
 * Purpose: what the files must hold, checked without a browser, so the `test` chain
 *          catches it before the long hand run of test:page-golden:
 *          - every page draws `admin-tablet` on the tablet (#3274): between the phone
 *            (375) and the desktop (1280) lie the width steps of the page sheets, and a
 *            page without the state leaves them unseen;
 *          - every `navModule` names a page (test/page-golden-pages.js checkNavModules):
 *            public/permissions.js answers an unknown module with `write`, so a typo
 *            draws the read-only states without `html[data-module-readonly]` (#3284).
 * Run: npm run test:page-golden-pages
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PAGES, PAGE_FILES, checkNavModules } from './page-golden-pages.js';

// The loader imports the page files by a computed path; test:db-isolation cannot
// follow it and asks for DB_PATH, though no page file reaches server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

test('every page draws admin-tablet on the tablet', () => {
  assert.ok(Object.keys(PAGES).length > 0, 'the page files are loaded');
  for (const [name, spec] of Object.entries(PAGES)) {
    assert.equal(spec.states['admin-tablet']?.device, 'tablet', `${name}: admin-tablet on the tablet`);
    assert.equal(spec.states['admin-tablet']?.role, 'admin', `${name}: admin-tablet as the admin`);
  }
});

test('every navModule of the page files names a page', () => {
  for (const { name, spec } of PAGE_FILES) {
    assert.ok(spec.navModule && spec.navModule in PAGES, `${name}: navModule ${spec.navModule}`);
  }
  assert.equal(PAGES['split-expenses'].navModule, 'budget', 'split expenses are drawn inside the budget');
  assert.equal(PAGES.subscriptions.navModule, 'budget', 'subscriptions are drawn inside the budget');
  assert.equal(PAGES.notes.navModule, 'notes', 'a page without navModule takes its own name');
});

test('checkNavModules refuses a navModule that names no page', () => {
  const page = (/** @type {string} */ name, /** @type {string | undefined} */ navModule) => ({
    name, spec: { module: `/pages/${name}.js`, style: `/styles/${name}.css`, navModule, states: {} },
  });
  assert.doesNotThrow(() => checkNavModules([page('budget', 'budget'), page('split-expenses', 'budget')]));
  assert.throws(() => checkNavModules([page('budget', 'budget'), page('split-expenses', 'buget')]),
    /split-expenses\.js: `navModule` 'buget' is no page/);
});
