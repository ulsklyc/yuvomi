/**
 * Test: Wall tablets name the pairing address before a code exists (#2294)
 * Purpose: A tablet pairs at <origin>/pair, a public route, not through the
 *          sign-in page. That address used to appear only in the hint next to
 *          a freshly issued pairing code, so an admin who opened the page
 *          first - or whose instance signs in through OIDC only - had no way
 *          to learn it. Measured here on the real page markup: with no tablet
 *          and no code, the page shows the two steps and the address with
 *          this instance's own origin, visible (not folded behind "More"),
 *          ahead of the tablet list; the path is the router's public pair
 *          route; and every locale carries both steps. A load that was
 *          overtaken takes neither a new tablet nor its code off the page.
 * Run: npm run test:display-pairing-address (needs
 *      test/test-browser-loader.mjs for /api.js and /i18n.js)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { litDocument, nodesMarkup } from './lit-markup.js';
import { routerSource } from './page-files.js';
import { installGlobals, PlainEvent, settle, withStage } from './overview-harness/stage.js';

globalThis.window = { location: { origin: 'https://family.example' } };
globalThis.__apiStub = { get: async () => ({ data: [] }) };

const page = await import('../public/settings/pages/admin-displays.ts');

async function pageHtml() {
  let html = '';
  const container = {
    ownerDocument: litDocument,
    replaceChildren(/** @type {unknown[]} */ ...nodes) { html = nodesMarkup(nodes); },
    querySelector: () => null,
  };
  await page.render(/** @type {any} */ (container));
  return html;
}

test('with no tablet and no code, the page names the address and both steps', async () => {
  const html = await pageHtml();
  const steps = html.match(/<ol[^>]*id="display-pair-steps"[^>]*>([\s\S]*?)<\/ol>/);
  assert.ok(steps, 'an ordered list of pairing steps is on the page');
  const items = [...steps[1].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => m[1]);
  assert.equal(items.length, 2, 'two steps');
  assert.match(items[0], /settings\.displayPairStepCode/, 'step 1: create a tablet and a code here');
  assert.match(items[1], /settings\.displayPairStepOpen/, 'step 2: open the address on the tablet');
  assert.match(items[1], /<code id="display-pair-address" dir="ltr">https:\/\/family\.example\/pair<\/code>/,
    'the address carries this instance\'s own origin');

  const at = html.indexOf('id="display-pair-steps"');
  assert.ok(html.indexOf('</details>') < at, 'visible, not folded behind "More"');
  assert.ok(at < html.indexOf('id="display-list"'), 'ahead of the tablet list');
});

test('the address is the router\'s public pairing route', async () => {
  const router = routerSource();
  assert.match(router, /\{ path: '\/pair',\s+page: '\/pages\/pair-display\/index\.ts', requiresAuth: false/);
});

test('every locale carries both steps', async () => {
  const dir = new URL('../public/locales/', import.meta.url);
  for (const file of (await readdir(dir)).filter((f) => f.endsWith('.json'))) {
    const settings = JSON.parse(await readFile(new URL(file, dir), 'utf8')).settings ?? {};
    for (const key of ['displayPairStepCode', 'displayPairStepOpen']) {
      assert.ok(typeof settings[key] === 'string' && settings[key].trim(), `${file}: settings.${key}`);
    }
  }
});

/**
 * The page after a failed first load, with a retry on its way and a tablet
 * created meanwhile. GET /displays is answered by hand, in the order of `gets`.
 * @param {(page: { doc: any, list: any, gets: Array<{ resolve: (body: unknown) => void, reject: (err: Error) => void }>, hint: any }) => Promise<void>} fn
 */
const withRetryAndNewTablet = (fn) => withStage({ globals: { Event: PlainEvent } }, async ({ doc }) => {
  /** @type {any[]} */
  const gets = [];
  const restore = installGlobals({
    __apiStub: {
      get: () => new Promise((resolve, reject) => { gets.push({ resolve, reject }); }),
      post: async () => ({ data: { id: 8 } }),
    },
  });
  try {
    doc.body.insertAdjacentHTML('beforeend', '<div id="page"></div>');
    const container = /** @type {any} */ (doc.querySelector('#page'));
    const drawn = page.render(container);
    gets[0].reject(new Error('down'));
    await drawn;
    const list = container.querySelector('#display-list');
    list.querySelector('button').click();
    container.querySelector('#display-name').value = 'Flur';
    container.querySelector('#display-form').dispatchEvent(new PlainEvent('submit', { preventDefault() {} }));
    await settle();
    assert.equal(gets.length, 3, 'first load, retry, reload after creating');
    await fn({ doc, list, gets, hint: container.querySelector('#display-areas-hint') });
  } finally {
    restore();
  }
});

const TABLET = { id: 8, display_name: 'Flur', show_screensaver: false, device_settings: null, devices: [] };
const shown = (/** @type {any} */ list) => ({
  tablets: list.querySelectorAll('[data-display]').map((/** @type {any} */ el) => el.dataset.display),
  failure: Boolean(list.querySelector('[role="alert"]')),
});

test('a retry that fails after a tablet was created leaves the tablet on the page', () => withRetryAndNewTablet(async ({ list, gets }) => {
  gets[2].resolve({ data: [TABLET], area_modules: ['calendar'] });
  await settle();
  assert.deepEqual(shown(list), { tablets: ['8'], failure: false });
  gets[1].reject(new Error('down'));
  await settle();
  assert.deepEqual(shown(list), { tablets: ['8'], failure: false });
}));

test('a retry that answers late with the old list changes neither the list nor the areas', () => withRetryAndNewTablet(async ({ list, gets, hint }) => {
  gets[2].resolve({ data: [TABLET], area_modules: ['calendar'] });
  await settle();
  const areas = hint.textContent;
  gets[1].resolve({ data: [], area_modules: [] });
  await settle();
  assert.deepEqual(shown(list), { tablets: ['8'], failure: false });
  assert.deepEqual([hint.textContent, hint.hidden], [areas, false]);
}));

test('when the reload after creating fails, the retry before it still counts', () => withRetryAndNewTablet(async ({ list, gets }) => {
  gets[2].reject(new Error('down'));
  await settle();
  gets[1].resolve({ data: [TABLET], area_modules: ['calendar'] });
  await settle();
  assert.deepEqual(shown(list), { tablets: ['8'], failure: false });
}));

test('a load of a sheet that was closed meanwhile does not empty the sheet that is open', () => withRetryAndNewTablet(async ({ doc, gets }) => {
  // The sheet is left while the save runs and opened again: a new container, its own first load.
  doc.body.insertAdjacentHTML('beforeend', '<div id="again"></div>');
  const again = /** @type {any} */ (doc.querySelector('#again'));
  const reopened = page.render(again);
  // The closed sheet asks after the open one, and is answered first.
  const closed = doc.querySelector('#page');
  closed.querySelector('#display-list button').click();
  assert.equal(gets.length, 5, 'the open sheet, then the closed one');
  gets[4].resolve({ data: [TABLET], area_modules: ['calendar'] });
  await settle();
  gets[3].resolve({ data: [TABLET], area_modules: ['calendar'] });
  await reopened;
  assert.deepEqual(shown(again.querySelector('#display-list')), { tablets: ['8'], failure: false });
}));
