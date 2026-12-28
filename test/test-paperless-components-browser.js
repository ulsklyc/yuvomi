/**
 * Module: the Paperless components in the browser (phase 4, R3)
 * Purpose: what a person does with components/paperless-tags.ts and paperless-folders.ts, on
 *          real nodes with real requests: names from Paperless stay text, the tag dialog shows
 *          and finds tags by name and ID and never writes an unverified selection, the folder
 *          list, its documents and its editor say what the answers said, a failed answer offers
 *          the retry. Written against the string markup before both files were redrawn with
 *          lit-html: the suite reads the drawn page only, never the source.
 * Run: npm run test:paperless-components-browser (builds the test layout first; hangs in
 *      test:document-guards and in the CI job `renderer-browser`)
 *
 * NOT HERE: the way through the whole app with a Paperless API behind it
 * (test:paperless-tags-browser, test:paperless-folders-browser), the look (the page masters
 * components-documents), the account settings (test:settings-sync-browser).
 */
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, clickPastDeadTime } from './document-guards-harness.js';
import { openComponentPage } from './component-harness.js';

process.env.DB_PATH = process.env.DB_PATH || ':memory:';

const TAGS = '/components/paperless-tags.js';
const FOLDERS = '/components/paperless-folders.js';
const ROOT = '/api/v1/documents/dms/paperless';
const PATH = '/documents/dms/paperless/folders/1/documents/99/tags';
const MARKUP = '<img src=x onerror="window.__xss=1">&amp;';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {Awaited<ReturnType<typeof openComponentPage>>} */
let components;
/** Every write the page sent: method, path, body. @type {Array<[string, string, any]>} */
const sent = [];

before(async () => {
  harness = await startHarness();
  components = await openComponentPage(harness, { scripts: ['/lucide.min.js', '/lucide-scope.js'] });
  components.page.on('request', (req) => {
    if (req.method() === 'GET') return;
    const body = req.postData();
    sent.push([req.method(), new URL(req.url()).pathname, body ? JSON.parse(body) : null]);
  });
});

afterEach(async () => {
  assert.equal(await components.page.evaluate(() => /** @type {any} */ (window).__xss ?? null), null, 'a name ran as markup');
  await components.page.evaluate(async (path) => (await import(path)).closeModal({ force: true }), '/components/modal/index.js');
  await components.clear();
  sent.length = 0;
  // A refused request is part of a case: the browser reports the status itself.
  assert.deepEqual(components.takeErrors().filter((e) => !/status of (409|503)/.test(e)), [], 'the page reported errors');
});

after(async () => {
  await components?.close();
  await harness?.close();
});

/** @param {string} key @param {Record<string, unknown>} [params] @returns {Promise<string>} */
const said = (key, params = {}) => components.page.evaluate(async (path, k, p) => (await import(path)).t(k, p), '/i18n.js', key, params);
/** Waits until `fn(...args)` is true in the page. @param {(...args: any[]) => any} fn @param {...any} args */
const until = (fn, ...args) => components.page.waitForFunction(fn, { timeout: 5000 }, ...args);
/** @param {string} selector @returns {Promise<Array<string | undefined>>} */
const texts = (selector) => components.page.$$eval(selector, (els) => els.map((el) => el.textContent?.replace(/\s+/g, ' ').trim()));
/** The hidden and disabled state of a control. @param {string} selector */
const state = (selector) => components.page.$eval(selector, (el) => ({ hidden: /** @type {HTMLElement} */ (el).hidden, disabled: /** @type {any} */ (el).disabled ?? false }));

// ── the tag dialog ─────────────────────────────────────────────────────

/** Opens the tag dialog over a stubbed answer and waits until it is no longer loading. @param {Record<string, unknown>} data */
async function openTags(data) {
  components.stub('GET', `/api/v1${PATH}`, { data });
  await components.render(TAGS, (_root, mod, path, title) => {
    const w = /** @type {any} */ (window);
    w.__saved = 0;
    mod.openPaperlessTags({ path, title, onSaved: () => { w.__saved++; } });
  }, PATH, MARKUP);
  await until(() => document.querySelector('.modal-panel [data-pl-tag-reload]:not([disabled])') !== null);
}
const choices = () => texts('[data-pl-tag-list] label');
const checked = () => components.page.$$eval('[data-pl-tag-list] input:checked', (els) => els.map((el) => /** @type {HTMLInputElement} */ (el).value));

test('tags: the dialog shows names plus IDs as text and finds them by ID', async () => {
  await openTags({ tags: [{ id: 7, name: MARKUP }, { id: 150, name: 'Insurance' }], tag_ids: [7, 150], can_edit: false });
  assert.deepEqual(await choices(), [`${MARKUP} (#7)`, 'Insurance (#150)']);
  assert.deepEqual(await texts('.modal-panel__title'), [await said('documents.paperless.tags.title', { name: MARKUP })]);
  assert.deepEqual(await checked(), ['7', '150']);
  assert.deepEqual([(await state('.modal-panel [type="submit"]')).hidden, (await state('.modal-panel fieldset')).disabled], [true, true], 'read only: nothing to save');
  await components.page.type('#pl-tag-search', '150');
  await until(() => document.querySelectorAll('[data-pl-tag-list] label').length === 1);
  assert.deepEqual(await choices(), ['Insurance (#150)']);
});

test('tags: unreadable names keep the assigned ID and say why', async () => {
  await openTags({ tags: [{ id: 150, name: '#150' }], tag_ids: [150], unresolved_tag_ids: [150], can_edit: false });
  assert.deepEqual(await choices(), ['#150'], 'the ID is not said twice');
  assert.equal((await state('[data-pl-tag-names-warning]')).hidden, false);
});

test('tags: Save after an incomplete load loads again and writes nothing', async () => {
  components.stub('GET', `${ROOT}/tags`, { error: 'catalogue unavailable' }, 503);
  await openTags({ tags: [{ id: 7, name: 'House' }], tag_ids: [7], can_edit: true, account_id: 1 });
  await until(() => document.querySelector('[data-pl-tag-error]:not([hidden])') !== null);
  assert.deepEqual(await texts('[data-pl-tag-error]'), [await said('documents.paperless.errors.unavailable')]);
  assert.deepEqual([(await state('.modal-panel fieldset')).disabled, (await state('.modal-panel [type="submit"]')).disabled], [true, false]);
  components.stub('GET', `${ROOT}/tags`, { data: [{ id: 7, name: 'House' }], meta: { has_more: false } });
  await components.page.$eval('#paperless-tags-form', (form) => /** @type {HTMLFormElement} */ (form).requestSubmit());
  await until(() => document.querySelector('.modal-panel fieldset:not([disabled])') !== null);
  assert.deepEqual([(await state('[data-pl-tag-error]')).hidden, sent], [true, []]);
});

test('tags: a selection survives the search and more pages, a tag outside the allowed ones stays locked', async () => {
  components.stub('GET', `${ROOT}/tags`, { data: [{ id: 8, name: 'Car' }, { id: 9, name: 'Tax' }], meta: { has_more: true } });
  await openTags({ tags: [{ id: 7, name: 'House' }], tag_ids: [7], can_edit: true, account_id: 1, editable_tag_ids: [8, 9, 10] });
  assert.deepEqual(await components.page.$$eval('[data-pl-tag-list] input', (els) => els.map((el) => /** @type {HTMLInputElement} */ (el).disabled)), [true, false, false]);
  await components.page.$eval('[data-pl-tag-list] input[value="8"]', (el) => /** @type {HTMLElement} */ (el).click());
  assert.deepEqual(await texts('[data-pl-tag-status]'), [await said('documents.paperless.tags.selection', { count: 2 })]);
  await components.page.type('#pl-tag-search', 'tax');
  await until(() => document.querySelectorAll('[data-pl-tag-list] label').length === 1);
  components.stub('GET', `${ROOT}/tags`, { data: [{ id: 10, name: 'Tax 2020' }], meta: { has_more: false } });
  await components.page.$eval('[data-pl-tag-more]', (el) => /** @type {HTMLElement} */ (el).click());
  await until(() => document.querySelectorAll('[data-pl-tag-list] label').length === 2);
  assert.equal((await state('[data-pl-tag-more]')).hidden, true);
  components.stub('PUT', `/api/v1${PATH}`, { data: {} });
  await components.page.$eval('#paperless-tags-form', (form) => /** @type {HTMLFormElement} */ (form).requestSubmit());
  await until(() => document.querySelector('#paperless-tags-form') === null && /** @type {any} */ (window).__saved === 1);
  assert.deepEqual(sent, [['PUT', `/api/v1${PATH}`, { tags: [7, 8], expected_tags: [7] }]]);
});

// ── the folders ────────────────────────────────────────────────────────

const FOLDER = { id: 1, name: MARKUP, account_id: 1, view_id: 5, tag_filter: null, created_by: 1, visibility: 'restricted', allowed_member_ids: [2], can_manage: true };
const OTHER = { ...FOLDER, id: 2, name: 'Tax', can_manage: false, visibility: 'private', allowed_member_ids: [] };
const DOC = { id: '101', title: MARKUP, filename: 'a.pdf', url: 'https://paperless.example.test/documents/101', display: { created: '2020-03-02', correspondent: MARKUP, archive_serial_number: 0, tags: '' } };
const META = { page: 1, count: 51, has_more: true, display_fields: ['created', 'correspondent', 'archive_serial_number', 'tags', 'nonsense'] };

/** Mounts the folders next to an empty content area. @param {any} [answer] @param {any} [options] @param {number} [status] */
async function mountFolders(answer = { data: [FOLDER, OTHER] }, options = {}, status = 200) {
  components.stub('GET', `${ROOT}/folders`, answer, status);
  await components.render(FOLDERS, async (root, mod, opts) => {
    const w = /** @type {any} */ (window);
    w.__active = [];
    const sidebar = document.createElement('aside');
    const content = document.createElement('section');
    content.hidden = true;
    root.append(sidebar, content);
    w.__folders = await mod.mountPaperlessFolders({ sidebar, content, accounts: [{ id: 1, name: opts.markup }], canManage: true, userId: 1,
      members: [{ id: 1, display_name: 'Ada' }, { id: 2, display_name: opts.markup }],
      onActiveChange: (/** @type {boolean} */ active, /** @type {any} */ folder) => { w.__active.push([active, folder?.id ?? null]); }, ...opts });
  }, { markup: MARKUP, ...options });
}
/** @param {string} selector */
const click = (selector) => components.page.$eval(selector, (el) => /** @type {HTMLElement} */ (el).click());
async function openFolder() {
  components.stub('GET', `${ROOT}/folders/1/documents`, { data: [DOC, { ...DOC, id: '102', title: 'Letter', url: 'javascript:alert(1)', display: {} }], meta: META });
  await click('[data-pl-folder="1"]');
  await until(() => document.querySelectorAll('.paperless-folder__document').length === 2);
}

test('folders: the list names each folder as text and offers the pencil only where it may be managed', async () => {
  await mountFolders();
  assert.deepEqual(await texts('.documents-folder-item__name'), [MARKUP, 'Tax']);
  assert.deepEqual(await components.page.$$eval('[data-pl-edit]', (els) => els.map((el) => [el.getAttribute('data-pl-edit'), el.getAttribute('aria-label')])),
    [['1', await said('documents.paperless.editNamed', { name: MARKUP })]]);
  assert.equal(await components.page.$$eval('i[data-lucide]', (els) => els.length), 0, 'every icon is drawn');
  assert.deepEqual(await components.page.$$eval('[data-pl-folder]', (els) => els.map((el) => el.getAttribute('aria-current'))), ['false', 'false']);
});

test('folders: a failed list says so and loads again', async () => {
  await mountFolders({ error: 'down' }, {}, 503);
  assert.deepEqual(await texts('aside [role="alert"]'), [await said('documents.paperless.errors.unavailable')]);
  components.stub('GET', `${ROOT}/folders`, { data: [OTHER] });
  await click('[data-pl-retry]');
  await until(() => document.querySelector('[data-pl-folder="2"]') !== null);
  assert.deepEqual(await texts('aside [role="alert"]'), []);
});

test('folders: without a folder, an account to manage or an error the list stays away', async () => {
  await mountFolders({ data: [] }, { canManage: false });
  assert.equal((await state('aside')).hidden, true);
});

test('folders: a folder shows its documents as text, with the chosen fields and a foreign link only for http', async () => {
  await mountFolders();
  await openFolder();
  assert.deepEqual(await texts('.paperless-folder__title'), [MARKUP]);
  assert.deepEqual(await texts('.paperless-folder__document .list-row__name'), [MARKUP, 'Letter']);
  assert.deepEqual(await components.page.$$eval('.paperless-folder__document:first-child [data-pl-field]', (els) => els.map((el) => [el.getAttribute('data-pl-field'), el.querySelector('dd')?.textContent])),
    [['created', (await components.page.evaluate(async (path) => (await import(path)).dateText('2020-03-02', { year: true }), '/utils/date-format.js'))], ['correspondent', MARKUP], ['archive_serial_number', '0'], ['tags', '-']]);
  assert.deepEqual(await components.page.$$eval('.paperless-folder__actions > a', (els) => els.map((el) => el.getAttribute('href'))), [`${ROOT}/folders/1/documents/101/preview`, `${ROOT}/folders/1/documents/102/preview`]);
  assert.deepEqual(await components.page.$$eval('[data-pl-external]', (els) => els.map((el) => el.getAttribute('data-pl-external'))), [DOC.url]);
  assert.deepEqual(await components.page.$$eval('[data-pl-tags]', (els) => els.map((el) => el.getAttribute('data-pl-title'))), [MARKUP, 'Letter']);
  assert.deepEqual([(await state('[data-pl-prev]')).disabled, (await state('[data-pl-next]')).disabled], [true, false]);
  assert.deepEqual(await components.page.$$eval('[data-pl-folder]', (els) => els.map((el) => el.getAttribute('aria-current'))), ['true', 'false']);
  assert.equal(await components.page.evaluate(() => document.activeElement?.className), 'paperless-folder__title', 'the focus follows into the folder');
  assert.equal(await components.page.$$eval('i[data-lucide]', (els) => els.length), 0, 'every icon is drawn');
});

test('folders: an empty folder and a failed one say so, and the failed one loads again', async () => {
  await mountFolders();
  components.stub('GET', `${ROOT}/folders/1/documents`, { error: 'down' }, 503);
  await click('[data-pl-folder="1"]');
  await until(() => document.querySelector('section [role="alert"]') !== null);
  assert.deepEqual([await texts('section h2'), await texts('section [role="alert"]')], [[MARKUP], [await said('documents.paperless.errors.unavailable')]]);
  components.stub('GET', `${ROOT}/folders/1/documents`, { data: [], meta: { ...META, count: 0, has_more: false } });
  await click('section [data-pl-refresh]');
  await until(() => document.querySelector('[data-pl-next]') !== null);
  assert.ok((await texts('section > [role="status"]')).includes(await said('documents.paperless.empty')));
  assert.equal((await state('[data-pl-next]')).disabled, true);
  await components.page.evaluate(() => /** @type {any} */ (window).__folders.close());
  assert.deepEqual(await components.page.$eval('section', (el) => [/** @type {HTMLElement} */ (el).hidden, el.childElementCount]), [true, 0]);
  assert.deepEqual(await components.page.evaluate(() => /** @type {any} */ (window).__active), [[true, 1], [true, 1], [false, null]]);
});

test('folders: the editor of a folder starts at what is stored and sends what was changed', async () => {
  await mountFolders();
  await click('[data-pl-edit="1"]');
  await components.page.waitForSelector('#paperless-folder-form');
  assert.deepEqual(await components.page.evaluate(() => {
    /** @param {string} id */
    const field = (id) => /** @type {HTMLInputElement} */ (document.getElementById(id));
    return { name: field('pl-name').value, audience: field('pl-visibility').value, source: field('pl-source'),
      members: [...document.querySelectorAll('#pl-members input')].map((el) => /** @type {HTMLInputElement} */ (el).checked),
      membersHidden: document.querySelector('.modal-panel div#pl-members')?.hasAttribute('hidden'), consentHidden: field('pl-consent').hidden,
      submit: /** @type {HTMLButtonElement} */ (document.querySelector('.modal-panel [type="submit"]')).disabled };
  }), { name: MARKUP, audience: 'restricted', source: null, members: [false, true], membersHidden: false, consentHidden: true, submit: false });
  assert.equal(await components.page.$('[data-pl-remove]') !== null, true);
  await components.page.$eval('#pl-name', (el) => { /** @type {HTMLInputElement} */ (el).value = ' Bills '; });
  components.stub('PUT', `${ROOT}/folders/1`, { data: { ...FOLDER, name: 'Bills' } });
  components.stub('GET', `${ROOT}/folders/1/documents`, { data: [], meta: { ...META, count: 0 } });
  await components.page.$eval('#paperless-folder-form', (form) => /** @type {HTMLFormElement} */ (form).requestSubmit());
  await until(() => document.querySelector('.paperless-folder__title')?.textContent === 'Bills');
  assert.deepEqual(sent, [['PUT', `${ROOT}/folders/1`, { name: 'Bills', visibility: 'restricted', confirm_share: false, allowed_member_ids: [2] }]]);
});

test('folders: a new folder takes its source from a saved view or from tags, all named as text', async () => {
  components.stub('GET', `${ROOT}/saved-views`, { data: [{ id: 5, name: MARKUP }], meta: { has_more: false } });
  components.stub('GET', `${ROOT}/filter-tags`, { data: [{ id: 7, name: MARKUP }], meta: { has_more: true } });
  await mountFolders();
  await click('[data-pl-add]');
  await until(() => document.querySelector('#pl-view:not([disabled]) option') !== null);
  assert.deepEqual([await texts('#pl-account option'), await texts('#pl-view option'), (await state('.modal-panel [type="submit"]')).disabled], [[MARKUP], [MARKUP], false]);
  assert.equal(await components.page.$('[data-pl-remove]'), null);
  await components.page.select('#pl-source', 'tags');
  await until(() => document.querySelector('[data-pl-filter-tags] input') !== null);
  assert.deepEqual(await texts('[data-pl-filter-tags] label'), [`${MARKUP} (#7)`]);
  assert.deepEqual([(await state('[data-pl-more-tags]')).hidden, (await state('[data-pl-view-source]')).hidden, (await state('[data-pl-tag-source]')).hidden], [false, true, false]);
});

test('folders: removing a folder that the server refuses keeps it and says why', async () => {
  await mountFolders();
  await components.page.evaluate(() => {
    for (const id of ['toast-container-polite', 'toast-container-assertive']) {
      document.getElementById(id)?.remove();
      document.body.append(Object.assign(document.createElement('div'), { id, className: 'toast-container' }));
    }
  });
  components.stub('DELETE', `${ROOT}/folders/1`, { error: 'down' }, 503);
  await click('[data-pl-edit="1"]');
  await components.page.waitForSelector('[data-pl-remove]');
  await clickPastDeadTime(components.page, '[data-pl-remove]');
  await components.page.waitForSelector('#confirm-modal-ok');
  await clickPastDeadTime(components.page, '#confirm-modal-ok');
  await until(() => document.querySelector('.toast-container .toast') !== null);
  assert.ok((await texts('.toast-container .toast')).join().includes(await said('documents.paperless.errors.unavailable')));
  assert.equal(await components.page.$('[data-pl-folder="1"]') !== null, true);
});
