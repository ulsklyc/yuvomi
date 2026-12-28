/**
 * Module: the shared read view in the browser (phase 4, R3)
 * Purpose: what a person does with components/detail-view: the sheet, the popover at its trigger
 *          and the detail column draw the same head, rows and footer from the same options; the
 *          sheet turns into the form and back without losing what was typed; the popover closes on
 *          Escape, on a click beside it and on the back gesture; late rows reach only the view
 *          they belong to. Written against the one-file component before it was cut and redrawn
 *          with lit-html: the suite reads the drawn page only, never the source.
 * Run: npm run test:detail-view-browser (builds the test layout first; hangs in
 *      test:document-guards and in the CI job `renderer-browser`)
 *
 * NOT HERE: what a page puts into its read view (the page suites), the look (the page masters),
 * the motion rules (test:motion), a popover followed by a dialog in the history
 * (test:overlay-history-browser).
 */
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './document-guards-harness.js';
import { openComponentPage } from './component-harness.js';
import { appStylesheets } from './page-golden.js';

process.env.DB_PATH = process.env.DB_PATH || ':memory:';

const MODULE = '/components/detail-view/index.js';
const MODAL = '/components/modal/index.js';
const FOCUS = '/components/dialog-focus.js';
const MARKUP = '<img src=x onerror="window.__xss=1">&amp;';
const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {Awaited<ReturnType<typeof openComponentPage>>} */
let components;

before(async () => {
  harness = await startHarness();
  components = await openComponentPage(harness, {
    scripts: ['/lucide.min.js', '/lucide-scope.js'],
    styles: appStylesheets(await (await fetch(`${harness.baseUrl}/`)).text()),
  });
  // The back gesture reaches an overlay through the router; the empty page has none.
  await components.page.evaluate(async (path) => {
    const { handleBackNavigation } = await import(path);
    addEventListener('popstate', () => { void handleBackNavigation(); });
  }, '/utils/overlay-history.js');
});

afterEach(async () => {
  assert.equal(await components.page.evaluate(() => /** @type {any} */ (window).__xss ?? null), null, 'a text ran as markup');
  await components.page.evaluate(async (modal, detail) => {
    await (await import(detail)).closeDetailView({ force: true, fokus: false });
    await (await import(modal)).closeModal({ force: true });
  }, MODAL, MODULE);
  await until(() => !document.querySelector('.modal-overlay, .detail-popover'));
  await components.clear();
  assert.deepEqual(components.takeErrors(), [], 'the page reported errors');
});

after(async () => {
  await components?.close();
  await harness?.close();
});

/**
 * Runs `fn(root, mod, kit, ...args)` in the page; `kit.log` collects what a case records and
 * `kit.anchor`/`kit.column` stand in the page. @param {(root: HTMLElement, mod: any, kit: any, ...args: any[]) => any} fn @param {...any} args
 */
async function stage(fn, ...args) {
  await components.render(MODULE, /** @type {any} */ (`async (root, mod, args) => {
    const w = window;
    w.__log = []; w.__view = null;
    root.insertAdjacentHTML('beforeend', '<p style="height: 120px"></p><button id="anchor" type="button">open</button><button id="other" type="button">other</button>'
      + '<section class="split-view__detail" id="column" style="display: block; position: absolute; inset-inline-start: 600px; top: 100px; width: 500px; height: 400px" tabindex="-1"></section>');
    document.getElementById('anchor').focus();
    const kit = { log: (...entry) => { w.__log.push(entry); }, anchor: document.getElementById('anchor'), column: document.getElementById('column'),
      form: (panel, pane, value = 'stored') => { pane.insertAdjacentHTML('beforeend', '<form id="probe-form" novalidate><input id="probe-field" value="' + value + '"><i data-lucide="bold"></i>'
        + '<div class="modal-panel__footer"><button type="button" class="btn" data-action="close-modal">cancel</button><button type="submit" class="btn" id="probe-save">save</button></div></form>');
        pane.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); w.__log.push(['submit', pane.querySelector('input').value]); }); } };
    w.__view = await (${fn.toString()})(root, mod, kit, ...args);
  }`), args);
}
const log = () => components.page.evaluate(() => /** @type {any} */ (window).__log);
/** Waits until `fn(...args)` is true in the page. @param {(...args: any[]) => any} fn @param {...any} args */
const until = (fn, ...args) => components.page.waitForFunction(fn, { timeout: 5000 }, ...args);
/** A closed sheet stays for its exit; waits until only what is open stands. */
const left = () => until(() => !document.querySelector('.modal-overlay--closing, .detail-popover--closing'));
/** @param {string} key @returns {Promise<string>} */
const said = (key) => components.page.evaluate(async (path, k) => (await import(path)).t(k), '/i18n.js', key);
/** @param {string} selector */
const click = (selector) => components.page.$eval(selector, (el) => /** @type {HTMLElement} */ (el).click());
/** @param {string} selector */
const texts = (selector) => components.page.$$eval(selector, (els) => els.map((el) => el.textContent?.trim()));
const focused = () => components.page.evaluate(() => document.activeElement?.id || document.activeElement?.className || document.activeElement?.tagName);
/** The buttons of the one footer that stands: id and look. @param {string} footer */
const buttons = (footer) => components.page.$$eval(`${footer} > button, ${footer} > .detail-view__more`, (els) => els.map((el) => [el.id || el.className.split(' ')[0],
  [...el.classList].find((c) => /^btn--(primary|secondary|ghost|danger)/.test(c)) ?? null]));
const isOpen = () => components.page.evaluate(() => /** @type {any} */ (window).__view.isOpen());
/** @param {any[]} sections */
const update = (sections) => components.page.evaluate((s) => /** @type {any} */ (window).__view.update(s), sections);

const ROWS = [
  { icon: 'clock', label: 'When', value: MARKUP },
  { label: 'Empty', value: '   ' }, { label: 'Hidden', value: 'x', hidden: true }, null, false,
  { group: 'Purchase', rows: [{ label: 'Shop', value: 'Corner' }, { label: 'None' }, null] },
  { group: 'Nothing', rows: [{ label: 'None', value: '' }] },
];
const SHEET = '.modal-panel';
const POPOVER = '#detail-view-popover';
const COLUMN = '#column';

/** Opens one view with the shared sample in `place`. @param {'sheet' | 'popover' | 'column'} place @param {any} [extra] */
const openSample = (place, extra = {}) => stage((_root, mod, kit, where, rows, title, more) => mod.openDetailView({
  title, sections: rows, accentColor: '#00668F',
  anchor: where === 'popover' ? kit.anchor : null, pane: where === 'column' ? kit.column : null,
  actions: [{ id: 'finish', label: 'Finish', icon: 'check', variant: 'primary', onClick: (/** @type {any} */ c) => kit.log('finish', typeof c.close, c.button.id) },
    { id: 'gone', label: 'Gone', hidden: true }, null,
    { id: 'remove', label: 'Remove', variant: 'danger-outline', align: 'start', onClick: () => kit.log('remove') }],
  edit: { mount: kit.form, standalone: () => kit.log('standalone') },
  onClose: () => kit.log('closed'), ...more,
}), place, ROWS, MARKUP, extra);
/** @type {Array<['sheet' | 'popover' | 'column', string, string, string]>} */
const PLACES = [['sheet', SHEET, '.modal-panel__title', '#detail-view-edit'], ['popover', POPOVER, '.detail-popover__title', '#detail-popover-edit'], ['column', COLUMN, '.split-view__detail-title', '#detail-pane-edit']];

for (const [place, box, title, edit] of PLACES) {
  test(`${place}: title, rows and groups as text, nothing without a value, edit as the one primary button at the end`, async () => {
    await openSample(place);
    assert.deepEqual(await texts(`${box} ${title}`), [MARKUP]);
    assert.deepEqual(await components.page.$$eval(`${box} .detail-row`, (els) => els.map((el) => [el.querySelector('.detail-row__label')?.textContent, el.querySelector('.detail-row__value')?.textContent, el.className])),
      [['When', MARKUP, 'detail-row detail-row--text'], ['Shop', 'Corner', 'detail-row detail-row--text']]);
    assert.deepEqual(await components.page.$$eval(`${box} .detail-group`, (els) => els.map((el) => [el.getAttribute('aria-label'), el.querySelector('h3')?.textContent, el.querySelectorAll('.detail-group__rows > .detail-row').length])), [['Purchase', 'Purchase', 1]]);
    assert.equal(await components.page.$eval(`${box} .detail-view__accent`, (el) => /** @type {HTMLElement} */ (el).style.getPropertyValue('--detail-accent')), '#00668F');
    assert.deepEqual(await buttons(`${box} .detail-view__footer`), [['finish', 'btn--secondary'], ['remove', 'btn--danger-outline'], [edit.slice(1), 'btn--primary']]);
    assert.equal(await components.page.$eval('#remove', (el) => el.classList.contains('detail-view__action--start')), true);
    assert.deepEqual(await components.page.$eval('#finish', (el) => [el.querySelector('.btn__label')?.textContent, /** @type {HTMLElement} */ (el).title, el.querySelector('svg.icon-md') !== null]), ['Finish', 'Finish', true], 'the word stays as a tooltip beside the icon');
    assert.deepEqual([await texts(`${edit} .btn__label`), await components.page.$$eval(`${box} i[data-lucide]`, (els) => els.length)], [[await said('common.edit')], 0]);
    await click('#finish');
    assert.deepEqual(await log(), [['finish', 'function', 'finish']]);
    assert.equal(await isOpen(), true, 'an action closes only when it asks to');
  });

  test(`${place}: late rows replace the rows of this view, and never those of a view that is gone`, async () => {
    await openSample(place);
    assert.equal(await update([{ icon: 'bell', label: 'Reminder', value: 'Soon' }]), true);
    assert.deepEqual(await texts(`${box} .detail-row__value`), ['Soon']);
    assert.equal(await components.page.$$eval(`${box} i[data-lucide]`, (els) => els.length), 0);
    await components.page.evaluate(async (path) => {
      const w = /** @type {any} */ (window);
      w.__old = w.__view;
      w.__view = (await import(path)).openDetailView({ title: 'B', sections: [{ label: 'B', value: 'b' }] });
    }, MODULE);
    assert.deepEqual(await components.page.evaluate(() => { const w = /** @type {any} */ (window); return [w.__old.isOpen(), w.__old.update([{ label: 'A', value: 'late' }]), w.__view.isOpen()]; }), [false, false, true]);
    await left();
    assert.deepEqual(await texts(`${SHEET} .detail-row__value`), ['b']);
  });

  test(`${place}: the own primary button stays where the view keeps it, edit stands quietly before it`, async () => {
    await openSample(place, { keepPrimary: true });
    assert.deepEqual(await buttons(`${box} .detail-view__footer`), [[edit.slice(1), 'btn--secondary'], ['finish', 'btn--primary'], ['remove', 'btn--danger-outline']]);
  });
}

test('rows: a node is taken as it is, long text and actions keep their form, the inline layout is a choice', async () => {
  await stage((_root, mod, kit) => {
    const node = document.createElement('ul');
    node.append(document.createElement('li'));
    return mod.openDetailView({ title: 'A', rowLayout: 'inline', sections: [
      { label: 'List', node }, { label: 'Note', value: 'a\nb', multiline: true },
      { label: 'Place', value: 'Berlin', action: { id: 'maps', label: 'Maps', icon: 'map', onClick: (/** @type {any} */ c) => kit.log('maps', c.button.id) } },
    ] });
  });
  assert.deepEqual(await components.page.$$eval('.detail-row', (els) => els.map((el) => el.className)), ['detail-row', 'detail-row detail-row--multiline detail-row--text', 'detail-row detail-row--text']);
  assert.equal(await components.page.$$eval('.detail-row__text > ul.detail-row__value > li', (els) => els.length), 1);
  assert.equal(await components.page.$$eval('.detail-view.detail-view--inline-rows', (els) => els.length), 1);
  assert.deepEqual(await components.page.$eval('#maps', (el) => [el.className, el.textContent, el.querySelector('svg') !== null, el.parentElement?.className]), ['btn btn--ghost btn--sm detail-row__action', 'Maps', true, 'detail-row detail-row--text']);
  await click('#maps');
  assert.deepEqual(await log(), [['maps', 'maps']]);
  assert.equal(await components.page.$('.modal-panel__footer'), null, 'without an action there is no footer');
});

test('rows: the shared rows of visibility and assignment name what is not the rule', async () => {
  assert.deepEqual(await components.page.evaluate(async (path) => {
    const { visibilityRow, assignedRow } = await import(path);
    return [...[null, 'all', 'private', 'assignees'].map(visibilityRow), assignedRow([{ display_name: 'A' }], 'Who'), assignedRow([{ display_name: 'A' }, {}, { display_name: 'B' }], 'Who'), assignedRow(null, 'Who', 'Guest')].map((row) => [row.icon, row.value]);
  }, MODULE), [['users', ''], ['users', ''], ['lock', await said('common.visibility.private')], ['users', await said('common.visibility.assignees')], ['user', 'A'], ['users', 'A, B'], ['user', 'Guest']]);
});

test('head: subtitle with its colour, two facts, people with picture or initials; nothing at all draws none', async () => {
  await stage((_root, mod, _kit, name, picture) => mod.openDetailView({ title: 'A', accentColor: '#00668F', sections: [{ label: 'a', value: 'b' }],
    head: { dot: '#00668F', subtitle: ' Today, 20:00 ', subtitleLabel: 'When', facts: ['turns 41', '', 'in 26 days', 'too much'], peopleLabel: 'Assigned',
      people: [{ display_name: name, color: '#CE2A63' }, { display_name: 'Leo', avatar_data: picture }, { color: '#000000' }] } }), MARKUP, PIXEL);
  assert.deepEqual(await components.page.$eval('.detail-head', (head) => {
    const dot = /** @type {HTMLElement} */ (head.querySelector('.detail-head__dot'));
    const [initials, pictured] = /** @type {HTMLElement[]} */ ([...head.querySelectorAll('.detail-head__avatar')]);
    const img = /** @type {HTMLImageElement} */ (pictured.querySelector('img'));
    return { cls: head.className, line: head.querySelector('.detail-head__subtitle')?.textContent, spoken: head.querySelector('.sr-only')?.textContent,
      dot: [dot.style.getPropertyValue('--detail-accent'), dot.getAttribute('aria-hidden')], facts: [...head.querySelectorAll('.detail-head__fact')].map((el) => el.textContent),
      people: [head.querySelector('ul')?.getAttribute('aria-label'), ...[...head.querySelectorAll('.detail-head__name')].map((el) => el.textContent)],
      avatar: [initials.getAttribute('aria-hidden'), initials.style.backgroundColor, initials.style.color !== '', initials.textContent !== ''], img: [img.alt, img.loading, img.getAttribute('src')],
      rowsAfter: head.nextElementSibling?.className };
  }), { cls: 'detail-head', line: 'When: Today, 20:00', spoken: 'When: ', dot: ['#00668F', 'true'], facts: ['turns 41', 'in 26 days'],
    people: ['Assigned', MARKUP, 'Leo'], avatar: ['true', 'rgb(206, 42, 99)', true, true], img: ['', 'lazy', PIXEL], rowsAfter: 'detail-view__rows' });

  await components.page.evaluate(async (path) => {
    const media = Object.assign(document.createElement('b'), { id: 'media' });
    (await import(path)).openDetailView({ title: 'B', accentColor: '#00668F', head: { media }, sections: [] });
  }, MODULE);
  assert.deepEqual(await components.page.$eval('#media', (el) => [el.parentElement?.className, el.closest('.detail-head')?.className, el.closest('.detail-head')?.nextElementSibling?.className]),
    ['detail-head__media', 'detail-head detail-head--media', 'detail-view__accent'], 'without a dot the accent line stays');
  await components.page.evaluate(async (path) => { (await import(path)).openDetailView({ title: 'C', head: { dot: '#00668F', subtitle: ' ', facts: [''], people: [{}] }, sections: [] }); }, MODULE);
  await left();
  assert.equal(await components.page.$('.detail-head'), null);
});

test('footer: rare actions fold into one menu, unless they are all there is', async () => {
  const rare = (/** @type {boolean} */ alone) => stage((_root, mod, kit, only) => mod.openDetailView({ title: 'A', sections: [], actions: [
    { id: 'copy', label: 'Duplicate', icon: 'copy', more: true, onClick: (/** @type {any} */ c) => kit.log('copy', c.button.className.includes('detail-view__more-btn')) },
    { id: 'export', label: 'Export', more: true }, ...(only ? [] : [{ id: 'edit', label: 'Edit', variant: 'primary' }]),
  ] }), alone);
  await rare(false);
  assert.deepEqual(await buttons('.detail-view__footer'), [['detail-view__more', null], ['edit', 'btn--primary']]);
  assert.deepEqual(await components.page.$eval('.detail-view__more', (el) => {
    const [trigger, panel] = /** @type {HTMLElement[]} */ ([...el.children]);
    return [trigger.getAttribute('aria-label'), trigger.getAttribute('aria-haspopup'), trigger.getAttribute('popovertarget') === panel.id, panel.getAttribute('role'), [...panel.children].map((item) => [item.id, item.getAttribute('role'), item.textContent, item.querySelector('svg') !== null])];
  }), [await said('common.moreActions'), 'menu', true, 'menu', [['copy', 'menuitem', 'Duplicate', true], ['export', 'menuitem', 'Export', false]]]);
  await click('.detail-view__more-btn');
  assert.equal(await components.page.$eval('.detail-view__more .popover-menu', (el) => el.matches(':popover-open')), true);
  assert.equal(await components.page.$eval('.detail-view__more-btn', (el) => el.getAttribute('aria-expanded')), 'true', 'the shared menu behaviour is wired');
  await click('#copy');
  assert.deepEqual([await log(), await components.page.$eval('.detail-view__more .popover-menu', (el) => el.matches(':popover-open'))], [[['copy', true]], false]);
  await components.page.evaluate(async (path) => { await (await import(path)).closeDetailView({ force: true }); }, MODULE);
  await left();
  await rare(true);
  assert.deepEqual(await buttons('.detail-view__footer'), [['copy', 'btn--secondary'], ['export', 'btn--secondary']]);
});

// ── the sheet and its form ─────────────────────────────────────────────

const headerAction = () => components.page.$eval('.modal-panel__action', (el) => ({ hidden: /** @type {HTMLElement} */ (el).hidden || getComputedStyle(el).display === 'none', text: el.textContent?.trim() }));
const formStands = () => until(() => document.querySelector('#probe-field') !== null && !document.querySelector('#probe-field')?.closest('[hidden]'));
const detailStands = () => until(() => document.querySelector('.detail-view__pane:not([hidden])') !== null);

test('sheet: opens without a field in focus, on edit, with no second edit in its head', async () => {
  await openSample('sheet');
  assert.equal(await focused(), 'detail-view-edit');
  assert.equal((await headerAction()).hidden, true);
  assert.equal(await components.page.$('#probe-field'), null, 'the form is built on demand');
  await components.page.evaluate(async (path) => { (await import(path)).openDetailView({ title: 'B', sections: [] }); }, MODULE);
  assert.match(await focused() ?? '', /modal-panel__close/, 'without edit the close button has the focus');
});

test('sheet: edit builds the form once, with icons, its footer on the panel and the stored values as the base', async () => {
  await stage((_root, mod, kit) => {
    let ready = () => {};
    /** @type {any} */ (window).__ready = () => ready();
    return mod.openDetailView({ title: 'A', sections: [{ label: 'a', value: 'b' }], onClose: () => kit.log('closed'),
      edit: { title: 'Edit A', ready: new Promise((resolve) => { ready = () => resolve(undefined); }), mount: (/** @type {any} */ panel, /** @type {any} */ pane) => { kit.log('mount'); kit.form(panel, pane); } } });
  });
  await click('#detail-view-edit');
  await click('#detail-view-edit');
  assert.deepEqual([await log(), await components.page.$('#probe-field')], [[], null], 'the form waits for what it needs');
  await components.page.evaluate(() => /** @type {any} */ (window).__ready());
  await formStands();
  assert.deepEqual(await log(), [['mount']], 'two clicks build one form');
  assert.deepEqual(await components.page.evaluate(() => ({ title: document.querySelector('.modal-panel__title')?.textContent, icons: document.querySelectorAll('.detail-view__form i[data-lucide]').length,
    footers: [...document.querySelectorAll('.modal-panel__footer')].map((el) => [el.parentElement?.classList.contains('modal-panel'), el.querySelector('#probe-save') !== null]), readHidden: /** @type {HTMLElement} */ (document.querySelector('.detail-view__pane')).hidden })),
  { title: 'Edit A', icons: 0, footers: [[true, true]], readHidden: true });
  assert.equal((await headerAction()).hidden, true, 'the footer has Cancel: the head offers no second way back');
  assert.equal(await focused(), 'probe-field');
  await click('#probe-save');
  assert.deepEqual((await log()).at(-1), ['submit', 'stored'], 'the lifted button still sends the form');
  await components.page.evaluate(async (path) => { await (await import(path)).closeDetailView(); }, MODULE);
  await until(() => !document.querySelector('.modal-overlay'));
  assert.deepEqual((await log()).at(-1), ['closed'], 'nothing was changed, so nothing is asked');
});

test('sheet: Cancel leads back to the reading, a second visit keeps what was typed, and closing asks about it', async () => {
  await openSample('sheet', { title: 'A' });
  await click('#detail-view-edit');
  await formStands();
  await components.page.evaluate(() => { const el = /** @type {HTMLInputElement} */ (document.querySelector('#probe-field')); el.value = 'typed'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await click('.modal-panel__footer [data-action="close-modal"]');
  await detailStands();
  assert.deepEqual([await texts('.modal-panel__title'), await buttons('.modal-panel > .modal-panel__footer'), await focused(), (await headerAction()).hidden],
    [['A'], [['finish', 'btn--secondary'], ['remove', 'btn--danger-outline'], ['detail-view-edit', 'btn--primary']], 'detail-view-edit', true]);
  await click('#detail-view-edit');
  await formStands();
  assert.deepEqual(await components.page.evaluate(() => [document.querySelectorAll('#probe-form').length, /** @type {HTMLInputElement} */ (document.querySelector('#probe-field')).value, document.querySelectorAll('.modal-panel__footer').length]), [1, 'typed', 1]);
  await click('.modal-panel__footer [data-action="close-modal"]');
  await detailStands();
  await components.page.evaluate((path) => { void import(path).then((mod) => mod.closeDetailView()); }, MODULE);
  await components.page.waitForSelector('#confirm-modal-ok');
  assert.equal(await components.page.$$eval('#probe-form', (els) => els.length), 1, 'closing waits for the answer');
  await click('#confirm-modal-ok');
  await until(() => !document.querySelector('.modal-overlay'));
  assert.equal(await isOpen(), false);
});

test('sheet: a form without Cancel goes back through the head, and the word is Back', async () => {
  await stage((_root, mod) => mod.openDetailView({ title: 'A', sections: [], edit: { label: 'Change', mount: (/** @type {any} */ _panel, /** @type {HTMLElement} */ pane) => { pane.append(Object.assign(document.createElement('input'), { id: 'probe-field' })); } } }));
  assert.deepEqual(await texts('#detail-view-edit'), ['Change']);
  await click('#detail-view-edit');
  await formStands();
  assert.deepEqual(await headerAction(), { hidden: false, text: await said('common.back') });
  await click('.modal-panel__action');
  await detailStands();
  assert.deepEqual([await focused(), (await headerAction()).hidden], ['detail-view-edit', true]);
});

test('sheet: closing by its own button ends the view', async () => {
  await openSample('sheet');
  await click('.modal-panel__close');
  await until(() => !document.querySelector('.modal-overlay'));
  assert.deepEqual([await isOpen(), await update([]), await log()], [false, false, [['closed']]]);
});

test('column: takes the sheet of the same entry along, and only that one', async () => {
  for (const [key, left] of [['contact:1', 0], ['contact:2', 1]]) {
    await stage((_root, mod, kit, other) => {
      mod.openDetailView({ title: 'sheet', key: 'contact:1', sections: [] });
      return mod.openDetailView({ title: 'column', key: other, pane: kit.column, sections: [] });
    }, key);
    await until((n) => document.querySelectorAll('.modal-overlay').length === n, left);
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    assert.deepEqual([await components.page.$$eval('.modal-overlay', (els) => els.length), await texts('.split-view__detail-title')], [left, ['column']], String(key));
    await components.page.evaluate(async (path) => { await (await import(path)).closeModal({ force: true }); }, MODAL);
    await until(() => !document.querySelector('.modal-overlay'));
    await components.clear();
  }
});

test('column: a sheet without a key and a dialog that took its place stay', async () => {
  await stage((_root, mod, kit) => {
    mod.openDetailView({ title: 'other module', sections: [] });
    return mod.openDetailView({ title: 'column', key: 'contact:1', pane: kit.column, sections: [] });
  });
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  assert.deepEqual(await texts('.modal-panel__title'), ['other module']);
  await components.page.evaluate(async (path) => { await (await import(path)).closeModal({ force: true }); }, MODAL);
  await left();
  await stage((_root, mod, kit, modal) => import(modal).then((m) => {
    mod.openDetailView({ title: 'sheet', key: 'contact:1', sections: [] });
    m.openModal({ title: 'form', content: '<p>x</p>' });
    return mod.openDetailView({ title: 'column', key: 'contact:1', pane: kit.column, sections: [] });
  }), MODAL);
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  assert.deepEqual(await texts('.modal-panel__title'), ['form']);
});

test('column: who keeps the unsaved sheet is asked again the next time', async () => {
  await openSample('sheet', { key: 'contact:1' });
  await click('#detail-view-edit');
  await formStands();
  await components.page.evaluate(() => { const el = /** @type {HTMLInputElement} */ (document.querySelector('#probe-field')); el.value = 'typed'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  const promote = () => components.page.evaluate(async (path) => { (await import(path)).openDetailView({ title: 'column', key: 'contact:1', pane: document.querySelector('#column'), sections: [] }); }, MODULE);
  await promote();
  await components.page.waitForSelector('#confirm-modal-cancel');
  await click('#confirm-modal-cancel');
  await until(() => !document.querySelector('#confirm-modal-cancel') && document.querySelector('#probe-form'));
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  await promote();
  await components.page.waitForSelector('#confirm-modal-ok');
  await click('#confirm-modal-ok');
  await until(() => !document.querySelector('.modal-overlay'));
  assert.deepEqual(await texts('.split-view__detail-title'), ['column']);
});

test('column: edit opens the form of the page, laid over the column', async () => {
  await stage((_root, mod, kit, modal) => import(modal).then((m) => mod.openDetailView({ title: 'A', pane: kit.column, sections: [], onClose: () => kit.log('closed'),
    actions: [{ id: 'done', label: 'Done', onClick: (/** @type {any} */ c) => c.close() }],
    edit: { standalone: () => m.openModal({ title: 'form', content: '<input id="probe-field">' }) } })), MODAL);
  assert.equal(await components.page.$eval('#detail-pane-edit', (el) => el.parentElement?.className), 'detail-view__footer split-view__detail-footer', 'the footer of the column is no dialog footer');
  await click('#detail-pane-edit');
  await components.page.waitForSelector('.modal-overlay');
  assert.equal(await components.page.$eval('.modal-overlay', (el) => el.classList.contains('modal-overlay--docked')), true);
  await click('#done');
  assert.deepEqual([await isOpen(), await log(), await components.page.$('.modal-overlay') !== null], [false, [['closed']], true], 'close of a column signs off and leaves a dialog alone');
});

// ── the popover ────────────────────────────────────────────────────────

test('popover: only with a trigger on a wide window, otherwise the sheet', async () => {
  const kinds = async () => components.page.evaluate(() => [document.querySelectorAll('#detail-view-popover').length, document.querySelectorAll('.modal-overlay').length]);
  await openSample('popover');
  assert.deepEqual(await kinds(), [1, 0]);
  await components.page.evaluate(async (path) => { await (await import(path)).closeDetailView(); }, MODULE);
  const size = components.page.viewport();
  await components.page.setViewport({ width: 767, height: 900 });
  try {
    await openSample('popover');
    assert.deepEqual(await kinds(), [0, 1]);
  } finally {
    await components.page.setViewport(/** @type {import('puppeteer').Viewport} */ (size));
  }
});

test('popover: a named dialog at its trigger, inside the window, that holds the focus', async () => {
  await openSample('popover');
  const seen = await components.page.$eval(POPOVER, (el) => {
    const [box, anchor] = [el, /** @type {HTMLElement} */ (document.querySelector('#anchor'))].map((node) => node.getBoundingClientRect());
    return { role: el.getAttribute('role'), modal: el.getAttribute('aria-modal'), named: document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent,
      below: Math.round(box.top - anchor.bottom), inside: box.left >= 8 && box.right <= innerWidth - 8, origin: /** @type {HTMLElement} */ (el).style.transformOrigin !== '' };
  });
  assert.deepEqual(seen, { role: 'dialog', modal: 'false', named: MARKUP, below: 8, inside: true, origin: true });
  assert.equal(await components.page.$$eval(`${POPOVER} > .modal-panel__footer`, (els) => els.length), 1, 'the toast placement knows the footer by this class');
  assert.equal(await focused(), 'detail-view-popover');
  await components.page.keyboard.press('Tab');
  assert.equal(await focused(), 'finish');
  await components.page.keyboard.down('Shift');
  await components.page.keyboard.press('Tab');
  await components.page.keyboard.up('Shift');
  assert.equal(await focused(), 'detail-popover-edit', 'from the first to the last');
  await components.page.keyboard.press('Tab');
  assert.equal(await focused(), 'finish', 'from the last to the first');
});

test('popover: Escape closes it and gives the focus back; the closed one frees its id at once and leaves by itself', async () => {
  await openSample('popover');
  await components.page.keyboard.press('Escape');
  assert.deepEqual(await components.page.evaluate(() => { const el = document.querySelector('.detail-popover'); return [document.querySelector('#detail-view-popover'), el && [el.classList.contains('detail-popover--closing'), /** @type {HTMLElement} */ (el).inert, el.getAttribute('aria-hidden')]]; }), [null, [true, true, 'true']]);
  assert.deepEqual([await focused(), await isOpen(), await log()], ['anchor', false, [['closed']]]);
  await until(() => !document.querySelector('.detail-popover'));
});

test('popover: a click beside it only closes it, a click inside does not', async () => {
  await openSample('popover');
  await components.page.evaluate(() => { document.querySelector('#other')?.addEventListener('click', () => { /** @type {any} */ (window).__log.push(['other']); }); });
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  await components.page.click(`${POPOVER} .detail-popover__title`);
  assert.equal(await isOpen(), true);
  await components.page.click('#other');
  assert.deepEqual([await isOpen(), await log()], [false, [['closed']]]);
  assert.notEqual(await focused(), 'anchor', 'who clicks elsewhere is not pulled back');
  await components.page.evaluate(async (path) => { (await import(path)).refocusAfterRender(); }, FOCUS);
  assert.notEqual(await focused(), 'anchor', 'nor by the redraw after it');
  await components.page.click('#other');
  assert.deepEqual((await log()).at(-1), ['other'], 'the next click works again');
});

test('popover: a click beside it does not follow the link there', async () => {
  await openSample('popover');
  await components.page.evaluate(() => {
    const link = Object.assign(document.createElement('a'), { id: 'link', href: '#followed', textContent: 'link' });
    document.querySelector('#other')?.after(link);
  });
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  const before = await components.page.evaluate(() => location.hash);
  await components.page.click('#link');
  assert.deepEqual([await isOpen(), await components.page.evaluate(() => location.hash)], [false, before]);
});

test('popover: a click on nothing drops the way back that an earlier close left', async () => {
  await openSample('popover');
  await components.page.keyboard.press('Escape');
  assert.equal(await focused(), 'anchor', 'the first close leaves a way back');
  await components.page.evaluate(async (path) => {
    const w = /** @type {any} */ (window);
    w.__view = (await import(path)).openDetailView({ title: 'B', anchor: document.querySelector('#other'), sections: [] });
  }, MODULE);
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  const spot = await components.page.evaluate(() => ({ x: innerWidth - 20, y: innerHeight - 20 }));
  await components.page.mouse.click(spot.x, spot.y);
  assert.deepEqual([await isOpen(), await components.page.evaluate(() => document.activeElement === document.body)], [false, true]);
  await components.page.evaluate(async (path) => { (await import(path)).refocusAfterRender(); }, FOCUS);
  assert.equal(await components.page.evaluate(() => document.activeElement === document.body), true, 'the redraw after it pulls nobody back');
});

test('popover: a button in a layer above it does what it says and closes it', async () => {
  await openSample('popover');
  await components.page.evaluate(() => {
    const layer = Object.assign(document.createElement('div'), { id: 'layer' });
    layer.setAttribute('role', 'alertdialog');
    layer.style.cssText = 'position: fixed; inset-block-end: 0; inset-inline-end: 0; z-index: 9999';
    layer.append(Object.assign(document.createElement('button'), { id: 'layer-ok', textContent: 'ok', onclick: () => { /** @type {any} */ (window).__log.push(['ok']); } }));
    document.querySelector('#anchor')?.parentElement?.append(layer);
  });
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  await components.page.click('#layer-ok');
  assert.deepEqual([await log(), await isOpen()], [[['closed'], ['ok']], false]);
});

test('popover: the back gesture closes it', async () => {
  await openSample('popover');
  await components.page.evaluate(() => { history.back(); });
  await until(() => !document.querySelector('#detail-view-popover'));
  assert.equal(await isOpen(), false);
});

test('popover: edit closes it and opens the form of the page; a new view takes its place', async () => {
  await openSample('popover');
  await click('#detail-popover-edit');
  assert.deepEqual([await log(), await components.page.$(POPOVER)], [[['closed'], ['standalone']], null]);
  await openSample('popover');
  await components.page.evaluate(async (path) => { const w = /** @type {any} */ (window); w.__view = (await import(path)).openDetailView({ title: 'B', anchor: document.querySelector('#other'), sections: [] }); }, MODULE);
  assert.deepEqual([await texts(`${POPOVER} h2`), await isOpen(), await log()], [['B'], true, [['closed']]]);
  assert.equal(await focused(), 'detail-view-popover');
  assert.deepEqual([await update([{ label: 'l', value: 'late' }]), await texts(`${POPOVER} .detail-row__value`)], [true, ['late']], 'the view it replaced did not take its number');
});

test('leaving for another module closes the view first and does not go back to its row', async () => {
  await openSample('popover');
  await components.page.evaluate(async (path, navigation) => {
    const w = /** @type {any} */ (window);
    const { registerNavigation } = await import(navigation);
    registerNavigation({ navigate: async (/** @type {string} */ url) => { w.__log.push([url, document.querySelector('#detail-view-popover') === null]); } });
    await (await import(path)).leaveDetailTo('/birthdays?open=4');
  }, MODULE, '/shell/navigation.js');
  assert.deepEqual(await log(), [['closed'], ['/birthdays?open=4', true]]);
  assert.notEqual(await focused(), 'anchor');
});
