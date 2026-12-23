/**
 * Module: tag manager and category manager in the browser (phase 4, R3 wave 2)
 * Purpose: what a person does with the two managers, on real nodes with real requests: names
 *          stay text, a row opens for renaming and for the question before a removal, the focus
 *          finds its row again, a change redraws its own part of the list and leaves what was
 *          typed elsewhere, a refused order leaves the list alone. Written against the string
 *          markup of both files before they were redrawn with lit-html: the suite reads the
 *          drawn page only, never the source.
 * Run: npm run test:managers-browser (builds the test layout first; hangs in
 *      test:document-guards and in the CI job `renderer-browser`)
 *
 * NOT HERE: the rows as markup (test:manager-endzone), the requests per option of
 * `configure()` and the sentences of a refusal (test:category-manager), the look
 * (the page masters components-tasks, components-budget, components-contacts).
 */
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './document-guards-harness.js';
import { openComponentPage } from './component-harness.js';
import { appStylesheets } from './page-golden.js';

process.env.DB_PATH = process.env.DB_PATH || ':memory:';

const TAG_MODULE = '/components/tag-manager.js';
const CATEGORY_MODULE = '/components/category-manager/index.js';
const TAGS = '/api/v1/tasks/tags';
const CATEGORIES = '/api/v1/__test/categories';
const MARKUP = '<img src=x onerror="window.__xss=1">&amp;';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {Awaited<ReturnType<typeof openComponentPage>>} */
let components;
/** Every write the page sent: method, path, body. @type {Array<[string, string, any]>} */
const sent = [];

before(async () => {
  harness = await startHarness();
  components = await openComponentPage(harness, {
    scripts: ['/lucide.min.js', '/lucide-scope.js'],
    // The sheets of the app: a dialog only leaves at the end of its exit animation.
    styles: appStylesheets(await (await fetch(`${harness.baseUrl}/`)).text()),
  });
  components.page.on('request', (req) => {
    if (req.method() === 'GET') return;
    const body = req.postData();
    sent.push([req.method(), decodeURIComponent(new URL(req.url()).pathname), body ? JSON.parse(body) : null]);
  });
});

afterEach(async () => {
  await components.clear();
  sent.length = 0;
  // A refusal is part of a case: the browser reports the status itself.
  assert.deepEqual(components.takeErrors().filter((e) => !/status of (?:404|409|500)/.test(e)), [], 'the page reported errors');
});

after(async () => {
  await components?.close();
  await harness?.close();
});

/** Mounts the element `tag` of `module`, `options` go to configure(). @param {string} module @param {string} tag @param {any} [options] */
async function mount(module, tag, options) {
  await components.render(module, async (root, _mod, name, toasts, opts) => {
    const w = /** @type {any} */ (window);
    w.__toasts = [];
    w.__events = [];
    w.__outside = [];
    w.__xss = null;
    // The toasts as they appear, whichever way the component calls them.
    for (const id of ['toast-container-polite', 'toast-container-assertive']) {
      document.getElementById(id)?.remove();
      document.body.append(Object.assign(document.createElement('div'), { id, className: 'toast-container' }));
    }
    w.yuvomi = { showToast: (await import(toasts)).showToast };
    w.__toastWatch ??= new MutationObserver((records) => {
      for (const node of records.flatMap((r) => [...r.addedNodes])) {
        if (!(node instanceof HTMLElement) || !node.classList.contains('toast')) continue;
        const type = [...node.classList].find((c) => /^toast--(?!out)/.test(c))?.slice(7) ?? 'default';
        w.__toasts.push([node.querySelector('span')?.textContent, type]);
      }
    });
    w.__toastWatch.observe(document.documentElement, { childList: true, subtree: true });
    root.onkeydown = (e) => { w.__outside.push(e.key); };
    const el = /** @type {any} */ (document.createElement(name));
    for (const event of ['tag-manager-changed', 'category-manager-changed']) {
      el.addEventListener(event, (/** @type {CustomEvent} */ e) => { w.__events.push(e.detail); });
    }
    root.appendChild(el);
    if (opts) el.configure(opts);
  }, tag, '/utils/toast-show.js', options);
}

/** @param {string} key @param {Record<string, unknown>} [params] @returns {Promise<string>} */
const said = (key, params = {}) => components.page.evaluate(async (path, k, p) => (await import(path)).t(k, p), '/i18n.js', key, params);
/** @param {string} selector @returns {Promise<Array<string | undefined>>} */
const texts = (selector) => components.page.$$eval(`#component-root ${selector}`, (els) => els.map((el) => el.textContent?.trim()));
/** @template T @param {string} name @returns {Promise<any>} */
const seen = (name) => components.page.evaluate((n) => /** @type {any} */ (window)[n], name);
/** Waits until `fn(...args)` is true in the page. @param {(...args: any[]) => any} fn @param {...any} args */
const until = (fn, ...args) => components.page.waitForFunction(fn, { timeout: 5000 }, ...args);
/** Lets every answer and every draw behind it arrive. */
const settled = () => components.page.evaluate(() => new Promise((r) => { setTimeout(r, 60); }));

/** Opens the menu of the row at `row` and takes the entry `action`. @param {string} row @param {string} action */
async function choose(row, action) {
  await components.page.click(`${row} .row-action--more`);
  await components.page.waitForSelector(`[data-action="${action}"]:popover-open, :popover-open [data-action="${action}"]`);
  await components.page.click(`:popover-open [data-action="${action}"]`);
}

/** Where the focus is: the row and the kind of control. */
const focus = () => components.page.evaluate(() => {
  const el = /** @type {HTMLElement} */ (document.activeElement);
  const row = /** @type {HTMLElement | null} */ (el.closest('[data-tag], [data-subkey], [data-key]'));
  const kind = ['row-action--more', 'list-row__drag', 'cat-row__name'].find((c) => el.classList.contains(c));
  return [row?.dataset.tag ?? row?.dataset.subkey ?? row?.dataset.key ?? null, kind ?? el.id ?? el.tagName];
});

// ── Tags ────────────────────────────────────────────────────────────────────

const TAG_LIST = [{ tag: 'errands', count: 4 }, { tag: 'garden', count: 2 }, { tag: 'school', count: 1 }];
/** @param {string} tag */
const tagRow = (tag) => `#component-root .cat-row[data-tag="${tag}"]`;

/** @param {Array<{ tag: string, count: number }>} [tags] */
async function openTags(tags = TAG_LIST) {
  components.stub('GET', TAGS, { data: tags });
  await mount(TAG_MODULE, 'yuvomi-tag-manager');
  await components.page.waitForSelector('#component-root .cat-row');
}

test('tags: name and count of every row, a name with markup stays text, the icon is drawn', async () => {
  await openTags([{ tag: MARKUP, count: 3 }, { tag: 'garden', count: 1 }]);
  assert.deepEqual(await texts('.cat-row__name'), [MARKUP, 'garden']);
  assert.deepEqual(await texts('.cat-row__count'), [await said('tasks.tagUsageCount', { count: 3 }), await said('tasks.tagUsageCount', { count: 1 })]);
  const first = await components.page.$eval('#component-root .cat-row', (row) => ({
    tag: /** @type {HTMLElement} */ (row).dataset.tag, images: row.querySelectorAll('img').length,
    svg: row.querySelectorAll('svg.cat-row__icon').length, open: row.querySelectorAll('i[data-lucide]').length,
    title: row.querySelector('.cat-row__name')?.getAttribute('title'),
  }));
  assert.deepEqual(first, { tag: MARKUP, images: 0, svg: 1, open: 0, title: await said('tasks.tagRenameLabel', { tag: MARKUP }) });
  assert.equal(await seen('__xss'), null);
  // The markup survives the way through the open row as well.
  await components.page.click('#component-root .cat-row__name');
  assert.equal(await components.page.$eval('#tag-rename-input', (el) => /** @type {HTMLInputElement} */ (el).value), MARKUP);
});

test('tags: without a tag, and when loading fails, one line says so', async () => {
  await openTags([]);
  assert.deepEqual(await texts('.cat-row'), [await said('tasks.tagsEmpty')]);
  await components.clear();
  components.stub('GET', TAGS, { error: 'no' }, 500);
  await mount(TAG_MODULE, 'yuvomi-tag-manager');
  await components.page.waitForSelector('#component-root .cat-row');
  assert.deepEqual(await texts('.cat-row'), [await said('tasks.tagsEmpty')]);
});

test('tags: renaming opens the row with the whole name selected, saves, tells and returns to the row', async () => {
  await openTags();
  await choose(tagRow('garden'), 'tag-rename');
  const field = await components.page.$eval('#tag-rename-input', (el) => {
    const input = /** @type {HTMLInputElement} */ (el);
    return { value: input.value, selected: [input.selectionStart, input.selectionEnd], focused: document.activeElement === input, max: input.maxLength };
  });
  assert.deepEqual(field, { value: 'garden', selected: [0, 6], focused: true, max: 64 });

  const after = [{ tag: 'errands', count: 4 }, { tag: 'yard', count: 2 }, { tag: 'school', count: 1 }];
  components.stub('PUT', `${TAGS}/garden`, { data: { tags: after, updated: 2, skipped: 1 } });
  await components.page.keyboard.type(' yard ');
  await components.page.keyboard.press('Enter');
  await components.page.waitForSelector(tagRow('yard'));
  assert.deepEqual(sent, [['PUT', `${TAGS}/garden`, { name: 'yard' }]]);
  assert.deepEqual(await focus(), ['yard', 'row-action--more']);
  const message = `${await said('tasks.tagsUpdated', { count: 2 })} ${await said('tasks.tagsSkippedLocked', { count: 1 })}`;
  assert.deepEqual(await seen('__toasts'), [[message, 'success']]);
  assert.deepEqual(await texts('[role="status"]'), [message]);
  assert.deepEqual(await seen('__events'), [{ tags: after }]);
});

test('tags: an unchanged or empty name sends nothing and closes the row', async () => {
  await openTags();
  for (const typed of [null, '   ']) {
    await components.page.click(`${tagRow('school')} .cat-row__name`);
    if (typed) await components.page.keyboard.type(typed);
    await components.page.keyboard.press('Enter');
    await components.page.waitForSelector(tagRow('school'));
    assert.deepEqual(await focus(), ['school', 'row-action--more']);
  }
  assert.deepEqual(sent, []);
  assert.deepEqual(await seen('__toasts'), []);
});

test('tags: removing asks in the row with the focus on Cancel; the row that moves up takes the focus', async () => {
  await openTags();
  await choose(tagRow('garden'), 'tag-delete');
  assert.deepEqual(await texts('.cat-row .cat-row__name'), ['errands', await said('tasks.tagDeleteConfirm', { tag: 'garden', count: 2 }), 'school']);
  assert.equal(await components.page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).hasAttribute('data-cancel')), true);
  await components.page.keyboard.press('Enter');
  assert.deepEqual(await focus(), ['garden', 'row-action--more'], 'Cancel leads back to the row');
  assert.deepEqual(sent, []);

  await choose(tagRow('garden'), 'tag-delete');
  components.stub('DELETE', `${TAGS}/garden`, { data: { tags: [TAG_LIST[0], TAG_LIST[2]], updated: 2 } });
  await components.page.click('#component-root [data-delete-confirm]');
  await until(() => document.querySelectorAll('#component-root .cat-row').length === 2);
  assert.deepEqual(await focus(), ['school', 'row-action--more']);
  assert.deepEqual(sent, [['DELETE', `${TAGS}/garden`, null]]);
  assert.deepEqual(await seen('__toasts'), [[await said('tasks.tagDeleted', { count: 2 }), 'success']]);
});

test('tags: Escape closes the open row only; without one it belongs to the dialog', async () => {
  await openTags();
  await components.page.click(`${tagRow('errands')} .cat-row__name`);
  await components.page.keyboard.type('half');
  await components.page.keyboard.press('Escape');
  assert.deepEqual(await texts('.cat-row__name'), ['errands', 'garden', 'school']);
  assert.deepEqual(await focus(), ['errands', 'row-action--more']);
  assert.equal((await seen('__outside')).includes('Escape'), false);
  await components.page.keyboard.press('Escape');
  assert.equal((await seen('__outside')).includes('Escape'), true);
  assert.deepEqual(sent, []);
});

test('tags: a refused rename keeps the row and what was typed; a tag that is gone reloads the list', async () => {
  await openTags();
  await components.page.click(`${tagRow('garden')} .cat-row__name`);
  components.stub('PUT', `${TAGS}/garden`, { error: 'no', code: 500 }, 500);
  await components.page.keyboard.type('yard');
  await components.page.keyboard.press('Enter');
  await until(() => /** @type {any} */ (window).__toasts.length === 1);
  assert.equal((await seen('__toasts'))[0][1], 'danger');
  assert.equal(await components.page.$eval('#tag-rename-input', (el) => /** @type {HTMLInputElement} */ (el).value), 'yard');

  components.stub('PUT', `${TAGS}/garden`, { error: 'gone', code: 404, reason: 'tasks_tag_not_found' }, 404);
  components.stub('GET', TAGS, { data: [TAG_LIST[0]] });
  await components.page.keyboard.press('Enter');
  await until(() => document.querySelectorAll('#component-root .cat-row').length === 1);
  assert.deepEqual(await texts('.cat-row__name'), ['errands']);
  assert.deepEqual(await seen('__events'), []);
});

// ── Categories ──────────────────────────────────────────────────────────────

const GROUPS = [
  { key: 'expense', labelKey: 'budget.expenses', addLabelKey: 'common.add', subcategories: true },
  { key: 'income', labelKey: 'budget.income', addLabelKey: 'common.save' },
];
const CATS = [
  { key: 'home', name: 'Home', type: 'expense', icon: 'house', subcategories: [{ key: 'rent', name: 'Rent' }, { key: 'power', name: 'Power' }] },
  { key: 'food', name: 'Food', type: 'expense', subcategories: [] },
  { key: 'wage', name: 'Wage', type: 'income' },
];
/** @param {string} key */
const catRow = (key) => `#component-root .cat-row[data-key="${key}"]`;
/** @param {string} key */
const subRow = (key) => `#component-root .cat-subrow[data-subkey="${key}"]`;
/** @param {string} group */
const addField = (group) => `#component-root .cat-add-form[data-group="${group}"] input`;

/** @param {any} [options] @param {any[]} [data] */
async function openCategories(options = {}, data = CATS) {
  components.stub('GET', CATEGORIES, { data });
  await mount(CATEGORY_MODULE, 'yuvomi-category-manager', { basePath: '/__test/categories', groups: GROUPS, supportsSubcategories: true, ...options });
  await components.page.waitForSelector('#component-root .cat-row');
}

/** Marks the nodes at `selector`: `kept()` says which of them still stand. @param {string} selector */
async function mark(selector) {
  await components.page.evaluate((s) => { /** @type {any} */ (window).__marked = [...document.querySelectorAll(s)]; }, `#component-root ${selector}`);
}
const kept = () => components.page.evaluate(() => /** @type {any} */ (window).__marked.map((/** @type {Node} */ el) => el.isConnected));

test('categories: groups with title, rows and add form, sub rows only where the group carries them', async () => {
  await openCategories({}, [{ ...CATS[0], name: MARKUP }, CATS[1], CATS[2]]);
  const groups = await components.page.$$eval('#component-root .cat-group', (els) => els.map((el) => ({
    key: /** @type {HTMLElement} */ (el).dataset.group,
    title: el.querySelector('.cat-group__title')?.textContent,
    rows: [...el.querySelectorAll('.cat-row > .cat-row__name')].map((n) => n.textContent),
    subs: [...el.querySelectorAll('.cat-sublist')].map((n) => `${/** @type {HTMLElement} */ (n).dataset.parent}: ${[...n.querySelectorAll('.cat-subrow__name')].map((x) => x.textContent)}`),
    add: el.querySelector('.cat-add-form button')?.textContent,
  })));
  assert.deepEqual(groups, [
    { key: 'expense', title: await said('budget.expenses'), rows: [MARKUP, 'Food'], subs: ['home: Rent,Power', 'food: '], add: await said('common.add') },
    { key: 'income', title: await said('budget.income'), rows: ['Wage'], subs: [], add: await said('common.save') },
  ]);
  const icons = await components.page.$eval(catRow('home'), (row) => ({
    mark: row.querySelectorAll(':scope > svg.cat-row__icon').length, handle: row.querySelectorAll('.cat-row__handle svg').length,
    open: row.querySelectorAll('i[data-lucide]').length, images: row.querySelectorAll('img').length,
  }));
  assert.deepEqual(icons, { mark: 1, handle: 1, open: 0, images: 0 });
  assert.equal(await components.page.$(`${catRow('food')} > .cat-row__icon`), null, 'no icon, no mark');
  assert.equal(await seen('__xss'), null);
});

test('categories: adding redraws its group and leaves the other with what was typed there', async () => {
  await openCategories();
  await components.page.type(addField('income'), 'half typed');
  await mark('.cat-group[data-group="income"], .cat-group[data-group="expense"]');
  components.stub('POST', CATEGORIES, { data: { key: 'car', name: 'Car', type: 'expense', subcategories: [] } }, 201);
  await components.page.type(addField('expense'), '  Car ');
  await components.page.keyboard.press('Enter');
  await components.page.waitForSelector(catRow('car'));
  assert.deepEqual(sent, [['POST', CATEGORIES, { name: 'Car', type: 'expense' }]]);
  assert.deepEqual(await kept(), [false, true], 'only the group that changed is new');
  const values = await components.page.$$eval('#component-root .cat-add-form input', (els) => els.map((el) => /** @type {HTMLInputElement} */ (el).value));
  assert.deepEqual(values, ['', 'half typed']);
  assert.deepEqual(await seen('__toasts'), [[await said('category.added'), 'success']]);
  assert.deepEqual(await seen('__events'), [{}]);
  // An empty name is no request.
  await components.page.focus(addField('expense'));
  await components.page.keyboard.press('Enter');
  assert.equal(sent.length, 1);
});

test('categories: the arrow key at the handle moves the row, the focus stays on the handle, the move is announced', async () => {
  await openCategories();
  components.stub('PATCH', `${CATEGORIES}/reorder`, { data: [CATS[1], CATS[0], CATS[2]] });
  await components.page.focus(`${catRow('home')} > .cat-row__actions .cat-row__handle`);
  await components.page.keyboard.press('ArrowDown');
  await until(() => /** @type {any} */ (window).__events.length === 1);
  assert.deepEqual(sent, [['PATCH', `${CATEGORIES}/reorder`, { order: ['food', 'home'], type: 'expense' }]]);
  assert.deepEqual(await texts('.cat-group[data-group="expense"] .cat-row > .cat-row__name'), ['Food', 'Home']);
  assert.deepEqual(await focus(), ['home', 'list-row__drag']);
  assert.deepEqual(await texts('[role="status"]'), [await said('category.reorderAnnounce', { name: 'Home', position: 2, total: 2 })]);
  // The menu goes the same way and gives the focus back to its button.
  components.stub('PATCH', `${CATEGORIES}/reorder`, { data: CATS });
  await choose(catRow('home'), 'up');
  await until(() => /** @type {any} */ (window).__events.length === 2);
  assert.deepEqual(await focus(), ['home', 'row-action--more']);
});

test('categories: a refused order draws nothing anew - order, focus and typed text stay', async () => {
  await openCategories();
  components.stub('PATCH', `${CATEGORIES}/reorder`, { error: 'no', code: 500 }, 500);
  await components.page.type(addField('expense'), 'half typed');
  await mark('.cat-row');
  await components.page.focus(`${catRow('home')} > .cat-row__actions .cat-row__handle`);
  await components.page.keyboard.press('ArrowDown');
  await until(() => /** @type {any} */ (window).__toasts.length === 1);
  await settled();
  assert.deepEqual(await kept(), [true, true, true]);
  assert.deepEqual(await focus(), ['home', 'list-row__drag']);
  assert.equal(await components.page.$eval(addField('expense'), (el) => /** @type {HTMLInputElement} */ (el).value), 'half typed');
  assert.deepEqual(await seen('__events'), []);
});

test('categories: a sub row is added and moved within its own list, the rows above stay', async () => {
  await openCategories();
  await mark('.cat-row');
  const [rent, power, water] = [{ key: 'rent', name: 'Rent' }, { key: 'power', name: 'Power' }, { key: 'water', name: 'Water' }];
  /** @param {...{ key: string, name: string }} subcategories */
  const homeWith = (...subcategories) => [{ ...CATS[0], subcategories }, CATS[1], CATS[2]];
  components.stub('POST', `${CATEGORIES}/home/subcategories`, { data: water }, 201);
  components.stub('GET', CATEGORIES, { data: homeWith(rent, power, water) });
  await components.page.type('#component-root .cat-subadd-form[data-parent="home"] input', 'Water');
  await components.page.keyboard.press('Enter');
  await components.page.waitForSelector(subRow('water'));
  assert.deepEqual(sent.splice(0), [['POST', `${CATEGORIES}/home/subcategories`, { name: 'Water' }]]);

  components.stub('PATCH', `${CATEGORIES}/home/subcategories/reorder`, { data: true });
  components.stub('GET', CATEGORIES, { data: homeWith(rent, water, power) });
  await components.page.focus(`${subRow('water')} .cat-subrow__handle`);
  await components.page.keyboard.press('ArrowUp');
  await until(() => /** @type {any} */ (window).__events.length === 2);
  assert.deepEqual(sent, [['PATCH', `${CATEGORIES}/home/subcategories/reorder`, { order: ['rent', 'water', 'power'] }]]);
  assert.deepEqual(await texts(`.cat-sublist[data-parent="home"] .cat-subrow__name`), ['Rent', 'Water', 'Power']);
  assert.deepEqual(await focus(), ['water', 'list-row__drag']);
  components.stub('GET', CATEGORIES, { data: homeWith(water, rent, power) });
  await choose(subRow('water'), 'sub-up');
  await until(() => /** @type {any} */ (window).__events.length === 3);
  assert.deepEqual(sent[1], ['PATCH', `${CATEGORIES}/home/subcategories/reorder`, { order: ['water', 'rent', 'power'] }]);
  assert.deepEqual(await focus(), ['water', 'row-action--more']);
  assert.deepEqual(await kept(), [true, true, true]);
  // The add form stays the last entry of the list.
  assert.equal(await components.page.$eval('#component-root .cat-sublist[data-parent="home"]', (ul) => Boolean(ul.lastElementChild?.querySelector('.cat-subadd-form'))), true);
});

const SORTABLE = '/vendor/sortablejs/sortable.esm.min.js';
/** Which of the lists at `selector` can be dragged right now. @param {string} selector @returns {Promise<boolean[]>} */
const draggable = (selector) => components.page.evaluate(async (path, s) => {
  const { default: Sortable } = await import(path);
  return [...document.querySelectorAll(s)].map((el) => Boolean(Sortable.get(el)));
}, SORTABLE, `#component-root ${selector}`);
/** SortableJS loads after the rows are drawn: a drag before that lands on nothing. @param {string} selector */
async function sortableReady(selector) {
  await until(async (/** @type {string} */ path, /** @type {string} */ s) => {
    const { default: Sortable } = await import(path);
    return [...document.querySelectorAll(s)].every((el) => Sortable.get(el));
  }, SORTABLE, `#component-root ${selector}`);
}

/** Drags the row at `from` by its handle over the row at `to`. @param {string} from @param {string} to */
async function drag(from, to) {
  const { page } = components;
  const box = async (/** @type {string} */ selector) => {
    const b = await (await page.$(selector))?.boundingBox();
    assert.ok(b, `${selector} has no box`);
    return b;
  };
  const start = await box(`${from} [data-reorder-handle]`);
  const end = await box(to);
  const x = start.x + start.width / 2;
  const y = start.y + start.height / 2;
  const goal = end.y + (end.y > start.y ? end.height * 0.8 : end.height * 0.2);
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 15; i += 1) {
    await page.mouse.move(x, y + ((goal - y) * i) / 15);
    await new Promise((r) => { setTimeout(r, 30); });
  }
  await new Promise((r) => { setTimeout(r, 250); });
  await page.mouse.up();
}

test('categories: a dragged sub row sends its list without the add form, the focus is not moved', async () => {
  await openCategories();
  await sortableReady('.cat-sublist');
  components.stub('PATCH', `${CATEGORIES}/home/subcategories/reorder`, { data: [
    { ...CATS[0], subcategories: [{ key: 'power', name: 'Power' }, { key: 'rent', name: 'Rent' }] }, CATS[1], CATS[2]] });
  await drag(subRow('rent'), subRow('power'));
  await until(() => /** @type {any} */ (window).__events.length === 1);
  assert.deepEqual(sent, [['PATCH', `${CATEGORIES}/home/subcategories/reorder`, { order: ['power', 'rent'] }]]);
  assert.deepEqual(await texts('.cat-sublist[data-parent="home"] .cat-subrow__name'), ['Power', 'Rent']);
  assert.deepEqual(await texts('[role="status"]'), [await said('category.reorderAnnounce', { name: 'Rent', position: 2, total: 2 })]);
});

test('categories: a refused drag puts the row back and keeps what was typed in the add forms', async () => {
  await openCategories();
  await sortableReady('.cat-list, .cat-sublist');
  await components.page.type(addField('expense'), 'half');
  await components.page.type('#component-root .cat-subadd-form[data-parent="home"] input', 'sub half');
  const values = () => components.page.$$eval('#component-root form input', (els) => els.map((el) => /** @type {HTMLInputElement} */ (el).value));
  const before = await values();
  assert.deepEqual(before, ['sub half', '', 'half', '']);
  components.stub('PATCH', `${CATEGORIES}/home/subcategories/reorder`, { error: 'no', code: 500 }, 500);
  await drag(subRow('rent'), subRow('power'));
  await until(() => /** @type {any} */ (window).__toasts.length === 1);
  await settled();
  assert.deepEqual(await texts('.cat-sublist[data-parent="home"] .cat-subrow__name'), ['Rent', 'Power']);
  assert.deepEqual(await values(), before);

  components.stub('PATCH', `${CATEGORIES}/reorder`, { error: 'no', code: 500 }, 500);
  await sortableReady('.cat-list');
  await drag(catRow('food'), catRow('home'));
  await until(() => document.querySelector('#component-root .cat-row')?.getAttribute('data-key') === 'home');
  await settled();
  assert.deepEqual(sent.map(([, path]) => path), [`${CATEGORIES}/home/subcategories/reorder`, `${CATEGORIES}/reorder`]);
  assert.deepEqual(await texts('.cat-group[data-group="expense"] .cat-row > .cat-row__name'), ['Home', 'Food']);
  assert.deepEqual(await values(), before);
});

test('categories: a redrawn part can be dragged again, the lists left alone never stop, a closed manager lets go', async () => {
  await openCategories();
  await sortableReady('.cat-list, .cat-sublist');
  await mark('.cat-list, .cat-sublist');
  const marked = () => components.page.evaluate(async (path) => {
    const { default: Sortable } = await import(path);
    return /** @type {any} */ (window).__marked.map((/** @type {HTMLElement} */ el) => [el.isConnected, Boolean(Sortable.get(el))]);
  }, SORTABLE);
  components.stub('POST', CATEGORIES, { data: { key: 'gift', name: 'Gift', type: 'income' } }, 201);
  await components.page.type(addField('income'), 'Gift');
  await components.page.keyboard.press('Enter');
  await components.page.waitForSelector(catRow('gift'));
  assert.deepEqual(await marked(), [[true, true], [true, true], [true, true], [false, false]]);
  await sortableReady('.cat-list, .cat-sublist');
  assert.deepEqual(await draggable('.cat-list, .cat-sublist'), [true, true, true, true]);
  await components.page.evaluate(() => document.querySelector('yuvomi-category-manager')?.remove());
  assert.deepEqual((await marked()).map((/** @type {boolean[]} */ [, live]) => live), [false, false, false, false]);
});

test('categories: the colour strip opens one at a time, a choice paints the mark and leaves the row', async () => {
  const colors = ['#2f7d4f', '#8a6d1f'];
  await openCategories({ groups: [GROUPS[1]], supportsSubcategories: false, colors }, [
    { key: 'a', name: 'A', type: 'income', icon: 'house', color: colors[1] }, { key: 'b', name: 'B', type: 'income' },
  ]);
  const marks = () => components.page.$$eval('#component-root .cat-row__mark', (els) => els.map((el) => [
    el.classList.contains('vivid-mark'), /** @type {HTMLElement} */ (el).style.getPropertyValue('--seal-accent'), el.getAttribute('aria-expanded'), el.querySelectorAll('svg').length,
  ]));
  assert.deepEqual(await marks(), [[true, colors[1], 'false', 1], [false, '', 'false', 0]]);
  await components.page.click(`${catRow('a')} .cat-row__mark`);
  await components.page.click(`${catRow('b')} .cat-row__mark`);
  const strips = () => components.page.$$eval('#component-root .cat-row__colors', (els) => els.map((el) => !(/** @type {HTMLElement} */ (el).hidden)));
  assert.deepEqual(await strips(), [false, true]);
  assert.equal(await components.page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).dataset.color), '', 'the focus is on "no colour", the value of the row');

  await mark('.cat-row');
  components.stub('PUT', `${CATEGORIES}/b`, { data: { key: 'b', name: 'B', type: 'income', color: colors[0] } });
  await components.page.click(`${catRow('b')} .color-swatch[data-color="${colors[0]}"]`);
  await until(() => /** @type {any} */ (window).__events.length === 1);
  assert.deepEqual(sent, [['PUT', `${CATEGORIES}/b`, { color: colors[0] }]]);
  assert.deepEqual(await marks(), [[true, colors[1], 'false', 1], [true, colors[0], 'true', 0]]);
  assert.deepEqual(await strips(), [false, true]);
  assert.deepEqual(await kept(), [true, true]);
});

test('categories: one shared form with a scope to choose, explained by a help button', async () => {
  await openCategories({
    supportsSubcategories: false, unifiedAdd: true, groupField: 'scope', addMaxLength: 80,
    addScopeLabelKey: 'noteCategories.scopeLabel', addScopeHelpKey: 'noteCategories.scopeHelp',
    groups: [{ key: 'personal', labelKey: 'noteCategories.personal' }, { key: 'household', labelKey: 'noteCategories.household' }],
  }, [{ id: 7, name: 'Mine', scope: 'personal' }]);
  const form = await components.page.$$eval('#component-root form', (els) => els.map((el) => ({
    max: el.querySelector('input')?.maxLength, options: [...el.querySelectorAll('option')].map((o) => o.value),
    label: el.querySelector('select')?.getAttribute('aria-label'),
    described: el.querySelector('select')?.getAttribute('aria-describedby') === el.querySelector('[role="tooltip"]')?.id,
    help: el.querySelectorAll('.category-scope-help svg').length,
  })));
  assert.deepEqual(form, [{ max: 80, options: ['personal', 'household'], label: await said('noteCategories.scopeLabel'), described: true, help: 1 }]);
  const expanded = () => components.page.$eval('#component-root .category-scope-help', (el) => el.getAttribute('aria-expanded'));
  await components.page.focus('#component-root .category-scope-help');
  assert.equal(await expanded(), 'true');
  await components.page.keyboard.press('Escape');
  assert.equal(await expanded(), 'false');
  assert.equal((await seen('__outside')).includes('Escape'), false, 'the dialog keeps standing');

  components.stub('POST', CATEGORIES, { data: { id: 8, name: 'Ours', scope: 'household' } }, 201);
  await components.page.select('#component-root [name="category-scope"]', 'household');
  await components.page.type('#component-root .cat-add-form input', 'Ours');
  await components.page.keyboard.press('Enter');
  await components.page.waitForSelector(catRow('8'));
  assert.deepEqual(sent, [['POST', CATEGORIES, { name: 'Ours', scope: 'household' }]]);
  assert.deepEqual(await components.page.$eval('#component-root form', (el) => [el.querySelector('input')?.value, el.querySelector('select')?.value]), ['', 'household']);
});

test('categories: renaming through the dialog puts the new name into the row', async () => {
  await openCategories();
  components.stub('PUT', `${CATEGORIES}/wage`, { data: { key: 'wage', name: 'Salary', type: 'income' } });
  await mark('.cat-group');
  await components.page.click(`${catRow('wage')} > .cat-row__name`);
  // The dialog selects the name once it has the focus: typing replaces it.
  await until(() => {
    const el = document.activeElement;
    return el instanceof HTMLInputElement && Boolean(el.closest('dialog.modal-overlay')) && el.selectionEnd === 4 && el.value === 'Wage';
  });
  await components.page.keyboard.type('Salary');
  await components.page.keyboard.press('Enter');
  await until(() => /** @type {any} */ (window).__events.length === 1);
  assert.deepEqual(sent, [['PUT', `${CATEGORIES}/wage`, { name: 'Salary' }]]);
  assert.deepEqual(await texts('.cat-group[data-group="income"] .cat-row__name'), ['Salary']);
  assert.deepEqual(await kept(), [true, false]);
});
