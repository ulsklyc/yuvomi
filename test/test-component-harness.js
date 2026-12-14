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

// --------------------------------------------------------
// Phase 3, P2: the lit-html manager in the harness
// --------------------------------------------------------

// Was a string reader in test-manager-endzone.js (`__test.listRowHtml`): the
// D10 end zone of a row - one visible action, then the handle last.
test('the row ends [edit][handle]; a foreign tile only [handle]; a single tile only [edit]', async () => {
  components.stub('GET', LIST, { data: [link({ id: 1, name: 'Mine' }), link({ id: 2, name: 'NAS', can_edit: false })] });
  await openManager();
  const zones = await components.page.$$eval('#shared-modal-overlay #quick-link-manage-list .quick-link-manage-row', (items) => items.map((li) => [...li.querySelectorAll(':scope > button, :scope > span.quick-link-manage-row__locked')]
    .map((el) => {
      if (el.matches('.list-row__drag[data-sortable-handle]') && el.tagName === 'BUTTON' && !el.hasAttribute('aria-hidden')) return 'handle';
      if (el.matches('.row-action[data-edit]')) return 'edit';
      return 'locked';
    })));
  assert.deepEqual(zones, [['edit', 'handle'], ['locked', 'handle']]);

  components.stub('GET', LIST, { data: [link({ name: 'Solo' })] });
  await openManager();
  const solo = await components.page.$$eval('#shared-modal-overlay .quick-link-manage-row > button', (els) => els.map((el) => (el.matches('[data-edit]') ? 'edit' : 'other')));
  assert.deepEqual(solo, ['edit']);
});

test('markup in a name and a javascript: URL render as text: no element, no script, no CSP violation', async () => {
  const name = '<img src=x onerror="window.__xss=1">Router';
  const url = 'javascript:alert(1)';
  components.stub('GET', LIST, { data: [link({ name, url })] });
  await components.render(MODULE, async () => {
    const w = /** @type {any} */ (window);
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await openManager();
  const row = await components.page.$eval('#shared-modal-overlay #quick-link-manage-list .quick-link-manage-row', (li) => ({
    name: li.querySelector('.quick-link-manage-row__name')?.textContent,
    dataName: /** @type {HTMLElement} */ (li).dataset.name,
    face: li.querySelector('[data-face]')?.textContent,
    images: li.querySelectorAll('img').length,
  }));
  assert.deepEqual(row, { name, dataName: name, face: 'I', images: 0 });

  await components.page.$eval('#shared-modal-overlay .quick-link-manage-row [data-edit]', (el) => /** @type {HTMLElement} */ (el).click());
  await components.page.waitForSelector('#shared-modal-overlay .quick-link-form');
  const form = await components.page.evaluate(() => ({
    name: /** @type {HTMLInputElement} */ (document.querySelector('#quick-link-name')).value,
    url: /** @type {HTMLInputElement} */ (document.querySelector('#quick-link-url')).value,
    images: document.querySelectorAll('#shared-modal-overlay img').length,
    // Every URL-bearing attribute in the dialog: none may carry the script URL.
    scriptUrls: [...document.querySelectorAll('#shared-modal-overlay [href], #shared-modal-overlay [src], #shared-modal-overlay [action], #shared-modal-overlay [formaction]')]
      .map((el) => el.getAttribute('href') ?? el.getAttribute('src') ?? el.getAttribute('action') ?? el.getAttribute('formaction'))
      .filter((v) => /^\s*javascript:/i.test(String(v))),
  }));
  assert.deepEqual(form, { name, url, images: 0, scriptUrls: [] });
  await new Promise((r) => setTimeout(r, 100));
  // `?? null`: an undefined field would not survive the JSON way out of the page.
  const outcome = await components.page.evaluate(() => ({ xss: /** @type {any} */ (window).__xss ?? null, csp: /** @type {any} */ (window).__csp }));
  assert.deepEqual(outcome, { xss: null, csp: [] });
});
