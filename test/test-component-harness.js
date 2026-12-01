/**
 * Module: component harness, demo suite (Phase 3, P0, decision E3)
 * Purpose: show and hold that test/component-harness.js carries a module test
 *          in a real browser without the app shell: the rows of the
 *          quick-links manager rendered from stubbed data, and the manager
 *          opened against the real API. The runtime per case (node --test
 *          prints it) is the number the plan compares with the page suite
 *          test:quick-links-browser for the Phase 4 test strategy.
 * Run: npm run test:component-harness (builds the test layout first, hangs in
 *      test:document-guards and in the CI job `fasting-browser`).
 *
 * The cases go through the module's real export (`openQuickLinksManager`):
 * dist/ carries no `__test` hooks (see test/component-harness.js).
 */

import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './document-guards-harness.js';
import { openComponentPage } from './component-harness.js';

// The page-side `import(path)` calls are browser URLs, but test:db-isolation
// cannot tell them from a Node import that might reach server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

const MODULE = '/components/quick-links-manager.js';
const LIST = '/api/v1/quick-links';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {Awaited<ReturnType<typeof openComponentPage>>} */
let components;

before(async () => {
  harness = await startHarness();
  components = await openComponentPage(harness);
});

// The runtime per case without the shared start (server, seed, browser),
// which node --test adds to the first case.
let started = 0;
beforeEach(() => {
  started = performance.now();
});

afterEach(async (t) => {
  console.log(`# ${(performance.now() - started).toFixed(1)} ms: ${t.name}`);
  await components.clear();
  assert.deepEqual(components.takeErrors(), [], 'the page reported errors');
});

after(async () => {
  await components?.close();
  await harness?.close();
});

/** @param {Partial<{ id: number, name: string, url: string, color: string | null, visibility: string, can_edit: boolean }>} over */
const link = (over) => ({ id: 1, name: 'Link', url: 'https://link.example', color: null, visibility: 'all', can_edit: true, ...over });

/**
 * Opens the manager in the empty page and waits for it.
 * @returns {Promise<unknown>} what `extra(i18n.t)` returns in the page
 */
async function openManager(extra = '') {
  return components.render(MODULE, async (_root, mod, i18nPath, keys) => {
    await mod.openQuickLinksManager({ onChange: () => {} });
    const { t } = await import(i18nPath);
    return Object.fromEntries(Object.entries(keys).map(([k, [key, params]]) => [k, t(key, params)]));
  }, '/i18n.js', extra ? JSON.parse(extra) : {});
}

test('a row shows name and host as text, also when the name carries markup', async () => {
  const name = '<img src=x onerror="window.__xss=1">Router';
  components.stub('GET', LIST, { data: [link({ name, url: 'https://router.example:8443/admin' })] });
  await openManager();
  const [row] = await components.page.$$eval('#shared-modal-overlay #quick-link-manage-list .quick-link-manage-row', (items) => items.map((li) => ({
    name: li.querySelector('.quick-link-manage-row__name')?.textContent,
    host: li.querySelector('.quick-link-manage-row__host')?.textContent,
    images: li.querySelectorAll('img').length,
  })));
  assert.deepEqual(row, { name, host: 'router.example:8443', images: 0 });
  assert.equal(await components.page.evaluate(() => /** @type {any} */ (window).__xss), undefined);
});

test('a handle only with more than one link, named by position; a foreign link has no edit button', async () => {
  components.stub('GET', LIST, { data: [link({ name: 'Solo' })] });
  await openManager();
  assert.equal(await components.page.$('#shared-modal-overlay #quick-link-manage-list [data-sortable-handle]'), null);

  components.stub('GET', LIST, { data: [link({ id: 1, name: 'Mine' }), link({ id: 2, name: 'NAS', can_edit: false, visibility: 'private' })] });
  const expected = /** @type {Record<string, string>} */ (await openManager(JSON.stringify({
    handle: ['shopping.reorderHandle', { name: 'NAS' }],
    position: ['shopping.reorderPosition', { index: 2, total: 2 }],
    locked: ['quickLinks.notYours', {}],
  })));
  const nas = await components.page.$eval('#shared-modal-overlay #quick-link-manage-list .quick-link-manage-row[data-name="NAS"]', (li) => ({
    handle: li.querySelector('[data-sortable-handle]')?.getAttribute('aria-label'),
    edit: Boolean(li.querySelector('[data-edit]')),
    locked: li.querySelector('.quick-link-manage-row__locked')?.textContent,
  }));
  assert.deepEqual(nas, { handle: `${expected.handle}, ${expected.position}`, edit: false, locked: expected.locked });
});

test('the whole manager opens against the real API in the empty page', async () => {
  const names = await components.render(MODULE, async (_root, mod, apiPath) => {
    const { api } = await import(apiPath);
    await api.post('/quick-links', { name: 'Harness', url: 'https://harness.example', visibility: 'all' });
    await mod.openQuickLinksManager({ onChange: () => {} });
    return [...document.querySelectorAll('#shared-modal-overlay #quick-link-manage-list .quick-link-manage-row')].map((li) => /** @type {HTMLElement} */ (li).dataset.name);
  }, '/api.js');
  assert.deepEqual(names, ['Harness']);
});
